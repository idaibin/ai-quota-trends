use std::{
    collections::{BTreeMap, HashMap, HashSet},
    env,
    fs::{self, File},
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use chrono::{DateTime, Local, Utc};
use rusqlite::{Connection, OpenFlags, types::ValueRef};
use serde::Deserialize;

use crate::{ModelTokenActivity, TokenUsageDay, TokenUsageHistoryDay};

pub(crate) fn desktop_database_path(home: &Path) -> PathBuf {
    home.join("Library/Application Support/com.qoder.app.stable/main.sqlite")
}

struct QoderUsageRead {
    models: Vec<ModelTokenActivity>,
    skipped_rows: usize,
}

pub fn read_qoder_model_activity(today: &str, since: &str) -> Result<Vec<ModelTokenActivity>> {
    let Some(home) = env::var_os("HOME").map(PathBuf::from) else {
        return Ok(Vec::new());
    };
    let database = desktop_database_path(&home);
    if !database.is_file() {
        return Ok(Vec::new());
    }
    type Cache = (PathBuf, String, String, Instant, Vec<ModelTokenActivity>);
    static CACHE: OnceLock<Mutex<Option<Cache>>> = OnceLock::new();
    let mut cache = CACHE.get_or_init(|| Mutex::new(None)).lock().ok();
    if let Some((path, day, start, read_at, models)) = cache.as_deref().and_then(Option::as_ref)
        && *path == database
        && day == today
        && start == since
        && read_at.elapsed() < Duration::from_secs(30)
    {
        return Ok(models.clone());
    }
    let QoderUsageRead { models, skipped_rows } =
        read_activity(&database, &home.join(".qoder/projects"), today, since)?;
    if skipped_rows > 0 {
        tracing::debug!(skipped_rows, "Skipped malformed Qoder usage snapshots");
    }
    if let Some(cache) = cache.as_deref_mut() {
        *cache =
            Some((database, today.to_owned(), since.to_owned(), Instant::now(), models.clone()));
    }
    Ok(models)
}

struct UsageSnapshot {
    session: String,
    request_set: String,
    start_ms: i64,
    end_ms: i64,
    total: u64,
}

fn read_activity(path: &Path, projects: &Path, today: &str, since: &str) -> Result<QoderUsageRead> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .context("open Qoder desktop usage database")?;
    db.busy_timeout(Duration::from_millis(250))?;
    let mut statement = db.prepare(
        "SELECT m.session_id, m.turn_credits_request_set_id, COALESCE(m.turn_started_at, m.created_at), m.turn_total_tokens,
                CASE WHEN json_valid(m.payload_json)
                     THEN json_extract(m.payload_json, '$.completedAt') END
         FROM chat_session_messages m
         JOIN chat_sessions s ON s.session_id = m.session_id
         WHERE s.execution_kind = 'local' AND m.role = 'assistant'
           AND m.status = 'completed' AND m.turn_total_tokens > 0
           AND length(trim(m.turn_credits_request_set_id)) > 0",
    )?;
    let mut snapshots = Vec::new();
    let mut skipped_rows = 0;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let snapshot: rusqlite::Result<Option<UsageSnapshot>> = (|| {
            let start_ms: i64 = row.get(2)?;
            let end_ms = match row.get_ref(4)? {
                ValueRef::Null => Some(start_ms),
                ValueRef::Text(value) => std::str::from_utf8(value)
                    .ok()
                    .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
                    .map(|time| time.timestamp_millis()),
                ValueRef::Integer(value) if (1_000_000_000..10_000_000_000).contains(&value) => {
                    Some(value * 1_000)
                }
                ValueRef::Integer(value)
                    if (1_000_000_000_000..10_000_000_000_000).contains(&value) =>
                {
                    Some(value)
                }
                _ => None,
            };
            let Some(end_ms) = end_ms.filter(|end_ms| *end_ms >= start_ms) else {
                return Ok(None);
            };
            Ok(Some(UsageSnapshot {
                session: row.get(0)?,
                request_set: row.get(1)?,
                start_ms,
                end_ms,
                total: row.get(3)?,
            }))
        })();

        match snapshot {
            Ok(Some(snapshot)) => snapshots.push(snapshot),
            Ok(None) | Err(_) => skipped_rows += 1,
        }
    }
    Ok(QoderUsageRead { models: aggregate(snapshots, projects, today, since), skipped_rows })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranscriptEntry {
    #[serde(rename = "type")]
    kind: String,
    session_id: Option<String>,
    timestamp: Option<DateTime<Utc>>,
    message: Option<TranscriptMessage>,
}

#[derive(Deserialize)]
struct TranscriptMessage {
    model: Option<String>,
}

fn read_model_events(
    projects: &Path,
    sessions: &HashSet<&str>,
) -> HashMap<String, Vec<(i64, String)>> {
    let mut events = HashMap::<String, Vec<(i64, String)>>::new();
    let Ok(project_dirs) = fs::read_dir(projects) else { return events };
    for dir in project_dirs.flatten() {
        if !dir.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let Ok(files) = fs::read_dir(dir.path()) else { continue };
        for file in files.flatten() {
            let path = file.path();
            let Some(session) = path.file_stem().and_then(|stem| stem.to_str()) else { continue };
            if path.extension().is_none_or(|extension| extension != "jsonl")
                || !sessions.contains(session)
                || !file.file_type().is_ok_and(|kind| kind.is_file())
            {
                continue;
            }
            let Ok(file) = File::open(path.as_path()) else { continue };
            for line in BufReader::new(file).lines().map_while(Result::ok) {
                let Ok(entry) = serde_json::from_str::<TranscriptEntry>(&line) else { continue };
                if entry.kind != "assistant" || entry.session_id.as_deref() != Some(session) {
                    continue;
                }
                if let (Some(time), Some(model)) =
                    (entry.timestamp, entry.message.and_then(|message| message.model))
                    && !model.is_empty()
                    && model
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
                {
                    events
                        .entry(session.to_owned())
                        .or_default()
                        .push((time.timestamp_millis(), model));
                }
            }
        }
    }
    events
}

fn aggregate(
    mut snapshots: Vec<UsageSnapshot>,
    projects: &Path,
    today: &str,
    since: &str,
) -> Vec<ModelTokenActivity> {
    snapshots.sort_unstable_by_key(|row| (row.end_ms, row.start_ms, row.total));
    let models =
        read_model_events(projects, &snapshots.iter().map(|row| row.session.as_str()).collect());
    let mut seen_totals = HashMap::<(&str, &str), u64>::new();
    let mut daily = BTreeMap::<(&str, String), (TokenUsageDay, HashSet<&str>)>::new();
    for row in &snapshots {
        // Background continuations repeat or increase the original request-set total.
        let previous = seen_totals.entry((&row.session, &row.request_set)).or_default();
        let delta = row.total.saturating_sub(*previous);
        let new_request = *previous == 0;
        *previous = (*previous).max(row.total);
        if delta == 0 {
            continue;
        }
        let Some(end) = DateTime::from_timestamp_millis(row.end_ms) else { continue };
        let day = end.with_timezone(&Local).format("%Y-%m-%d").to_string();
        if day.as_str() < since || day.as_str() > today {
            continue;
        }
        let mut candidates =
            models.get(&row.session).into_iter().flatten().filter_map(|(ms, model)| {
                (row.start_ms <= *ms && *ms <= row.end_ms).then_some(model.as_str())
            });
        let model = match candidates.next() {
            Some(first) if candidates.all(|candidate| candidate == first) => first,
            _ => "_unattributed",
        };
        let (usage, sessions) = daily.entry((model, day)).or_default();
        usage.total_tokens = usage.total_tokens.saturating_add(delta);
        usage.call_count += u64::from(new_request);
        sessions.insert(&row.session);
    }
    let mut histories = BTreeMap::<&str, Vec<TokenUsageHistoryDay>>::new();
    for ((model, day), (mut usage, sessions)) in daily {
        usage.session_count = sessions.len() as u64;
        histories.entry(model).or_default().push(TokenUsageHistoryDay { day, usage });
    }
    histories
        .into_iter()
        .map(|(model, history)| ModelTokenActivity {
            provider_id: "qoder".to_owned(),
            model_id: model.to_owned(),
            display_name: format!(
                "Qoder 桌面版 · {}",
                if model == "_unattributed" { "未归类" } else { model }
            ),
            today: history
                .iter()
                .find(|row| row.day == today)
                .map(|row| row.usage)
                .unwrap_or_default(),
            history,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_desktop_totals_without_recounting_cumulative_snapshots_or_guessing_model() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("main.sqlite");
        let project = directory.path().join("project");
        fs::create_dir(&project).unwrap();
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE chat_sessions(session_id TEXT, execution_kind TEXT, model TEXT);
             CREATE TABLE chat_session_messages(
                 session_id TEXT, turn_credits_request_set_id TEXT, turn_started_at INTEGER,
                 created_at INTEGER, turn_total_tokens INTEGER, role TEXT, status TEXT, payload_json TEXT
             );
             INSERT INTO chat_sessions VALUES ('session', 'local', 'later-model');
             INSERT INTO chat_sessions VALUES ('remote', 'remote', 'remote-model');",
        )
        .unwrap();
        let base = DateTime::parse_from_rfc3339("2026-12-08T12:00:00Z").unwrap().timestamp_millis();
        let day = DateTime::from_timestamp_millis(base)
            .unwrap()
            .with_timezone(&Local)
            .format("%Y-%m-%d")
            .to_string();
        for (session, request, start, total, status) in [
            ("session", "first", 0, 100, "completed"),
            ("session", "first", 10, 140, "completed"),
            ("session", "first", 20, 140, "completed"),
            ("session", "second", 30, 50, "completed"),
            ("session", "third", 40, 7, "interrupted"),
            ("remote", "fourth", 50, 8, "completed"),
        ] {
            let start = base + start * 1_000;
            let end = if request == "first" && total == 140 {
                serde_json::json!(start + 5_000)
            } else {
                serde_json::json!(
                    DateTime::from_timestamp_millis(start + 5_000).unwrap().to_rfc3339()
                )
            };
            db.execute(
                "INSERT INTO chat_session_messages VALUES (?1, ?2, ?3, ?3, ?4, 'assistant', ?5, ?6)",
                rusqlite::params![session, request, start, total, status, serde_json::json!({"completedAt": end}).to_string()],
            ).unwrap();
        }
        let jsonl = [(2, "used-model"), (12, "used-model"), (32, "a"), (33, "b")]
            .into_iter()
            .map(|(offset, model)| serde_json::json!({
                "type": "assistant",
                "sessionId": "session",
                "timestamp": DateTime::from_timestamp_millis(base + offset * 1_000).unwrap().to_rfc3339(),
                "message": {"model": model, "content": ["ignored"]},
            }).to_string())
            .collect::<Vec<_>>().join("\n");
        fs::write(project.join("session.jsonl"), jsonl).unwrap();
        db.execute(
            "INSERT INTO chat_session_messages VALUES ('session', 'broken', ?1, ?1, 999, 'assistant', 'completed', ?2)",
            rusqlite::params![base, serde_json::json!({"completedAt": "broken"}).to_string()],
        ).unwrap();
        let result = read_activity(&path, directory.path(), &day, &day).unwrap();
        assert_eq!(result.skipped_rows, 1);
        let models = result.models;
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].model_id, "_unattributed");
        assert_eq!(models[0].today.total_tokens, 50);
        assert_eq!(models[1].model_id, "used-model");
        assert_eq!(models[1].today.total_tokens, 140);
        assert_eq!(models[1].today.call_count, 1);
        assert_eq!(models[1].today.session_count, 1);
        assert_eq!(models[1].today.input_tokens, 0);
    }
}
