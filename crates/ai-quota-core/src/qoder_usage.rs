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
    let mut sessions =
        db.prepare("SELECT session_id FROM chat_sessions WHERE execution_kind = 'local'")?;
    let sessions = sessions
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    let models = aggregate(snapshots, projects, &sessions, today, since);
    Ok(QoderUsageRead { models, skipped_rows })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranscriptEntry {
    #[serde(rename = "type")]
    kind: String,
    session_id: Option<String>,
    timestamp: Option<DateTime<Utc>>,
    model_source: Option<String>,
    custom_provider_id: Option<String>,
    request_token_anchor: Option<RequestTokenAnchor>,
    message: Option<TranscriptMessage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestTokenAnchor {
    request_id: Option<String>,
}

#[derive(Deserialize)]
struct TranscriptMessage {
    id: Option<String>,
    model: Option<String>,
    stop_reason: Option<String>,
    usage: Option<TranscriptUsage>,
}

#[derive(Deserialize)]
struct TranscriptUsage {
    request_id: Option<String>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    total_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
}

struct CustomRequest {
    session: String,
    provider: String,
    request_id: Option<String>,
    message_id: Option<String>,
    model: String,
    timestamp: DateTime<Utc>,
    usage: TokenUsageDay,
}

#[derive(Default)]
struct TranscriptActivity {
    models: HashMap<String, Vec<(i64, String)>>,
    custom_requests: Vec<CustomRequest>,
}

fn read_transcript_activity(
    projects: &Path,
    local_sessions: &HashSet<String>,
    official_sessions: &HashSet<&str>,
) -> TranscriptActivity {
    let mut activity = TranscriptActivity::default();
    let Ok(project_dirs) = fs::read_dir(projects) else { return activity };
    for dir in project_dirs.flatten() {
        if !dir.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let Ok(files) = fs::read_dir(dir.path()) else { continue };
        for file in files.flatten() {
            let path = file.path();
            let Some(session) = path.file_stem().and_then(|stem| stem.to_str()) else { continue };
            if path.extension().is_none_or(|extension| extension != "jsonl")
                || !local_sessions.contains(session)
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
                let (Some(time), Some(message)) = (entry.timestamp, entry.message) else {
                    continue;
                };
                let Some(model) = message.model.filter(|model| {
                    !model.is_empty()
                        && model
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-/".contains(&byte))
                }) else {
                    continue;
                };
                if official_sessions.contains(session) {
                    activity
                        .models
                        .entry(session.to_owned())
                        .or_default()
                        .push((time.timestamp_millis(), model.clone()));
                }
                let Some(provider) = entry.custom_provider_id.filter(|id| !id.trim().is_empty())
                else {
                    continue;
                };
                if entry.model_source.as_deref() != Some("custom") || message.stop_reason.is_none()
                {
                    continue;
                }
                let Some(usage) = message.usage else { continue };
                let (Some(input), Some(output)) = (usage.input_tokens, usage.output_tokens) else {
                    continue;
                };
                // Qoder reports the full context input here. Cache reads are a split of that
                // input and must not be added to it again.
                let cached_input = usage.cache_read_input_tokens.unwrap_or_default().min(input);
                let total_tokens =
                    usage.total_tokens.unwrap_or_else(|| input.saturating_add(output));
                if total_tokens == 0 {
                    continue;
                }
                activity.custom_requests.push(CustomRequest {
                    session: session.to_owned(),
                    provider,
                    request_id: usage.request_id.filter(|id| !id.trim().is_empty()).or_else(|| {
                        entry
                            .request_token_anchor
                            .and_then(|anchor| anchor.request_id)
                            .filter(|id| !id.trim().is_empty())
                    }),
                    message_id: message.id.filter(|id| !id.trim().is_empty()),
                    model,
                    timestamp: time,
                    usage: TokenUsageDay {
                        total_tokens,
                        input_tokens: input,
                        cached_input_tokens: cached_input,
                        non_cached_input_tokens: input - cached_input,
                        call_count: 1,
                        session_count: 0,
                    },
                });
            }
        }
    }
    activity
}

type DailyActivity<'a> = BTreeMap<(&'a str, String), (TokenUsageDay, HashSet<&'a str>)>;

fn add_custom_requests<'a>(
    daily: &mut DailyActivity<'a>,
    requests: &'a [CustomRequest],
    snapshots: &[UsageSnapshot],
    today: &str,
    since: &str,
) {
    let mut covered = HashMap::<&str, Vec<(i64, i64)>>::new();
    for snapshot in snapshots {
        covered.entry(&snapshot.session).or_default().push((snapshot.start_ms, snapshot.end_ms));
    }
    let in_snapshot = |record: &CustomRequest| {
        covered.get(record.session.as_str()).is_some_and(|windows| {
            let timestamp = record.timestamp.timestamp_millis();
            windows.iter().any(|(start, end)| (*start..=*end).contains(&timestamp))
        })
    };
    // Some copies only record the assistant message ID. Reuse the corresponding request ID
    // when another copy provides it, and keep the last complete snapshot of each request.
    let aliases: HashMap<_, _> = requests
        .iter()
        .filter_map(|record| {
            Some((
                (record.provider.as_str(), record.message_id.as_deref()?),
                record.request_id.as_deref()?,
            ))
        })
        .collect();
    let mut seen = HashMap::<(&str, bool, &str), &CustomRequest>::new();
    for record in requests {
        let provider = record.provider.as_str();
        let message = record.message_id.as_deref();
        let request =
            record.request_id.as_deref().or_else(|| aliases.get(&(provider, message?)).copied());
        let Some(id) = request.or(message) else { continue };
        let key = (provider, request.is_some(), id);
        let current = seen.entry(key).or_insert(record);
        // Any copy covered by a desktop total wins over the fallback, including fork replays.
        if in_snapshot(record) || (!in_snapshot(current) && record.timestamp >= current.timestamp) {
            *current = record;
        }
    }
    for record in seen.into_values() {
        if in_snapshot(record) {
            continue;
        }
        let day = record.timestamp.with_timezone(&Local).format("%Y-%m-%d").to_string();
        if day.as_str() < since || day.as_str() > today {
            continue;
        }
        let (usage, sessions) = daily.entry((&record.model, day)).or_default();
        usage.total_tokens = usage.total_tokens.saturating_add(record.usage.total_tokens);
        usage.input_tokens = usage.input_tokens.saturating_add(record.usage.input_tokens);
        usage.cached_input_tokens =
            usage.cached_input_tokens.saturating_add(record.usage.cached_input_tokens);
        usage.non_cached_input_tokens =
            usage.non_cached_input_tokens.saturating_add(record.usage.non_cached_input_tokens);
        usage.call_count += 1;
        sessions.insert(&record.session);
    }
}

fn aggregate(
    mut snapshots: Vec<UsageSnapshot>,
    projects: &Path,
    local_sessions: &HashSet<String>,
    today: &str,
    since: &str,
) -> Vec<ModelTokenActivity> {
    snapshots.sort_unstable_by_key(|row| (row.end_ms, row.start_ms, row.total));
    let transcript = read_transcript_activity(
        projects,
        local_sessions,
        &snapshots.iter().map(|row| row.session.as_str()).collect(),
    );
    let mut seen_totals = HashMap::<(&str, &str), u64>::new();
    let mut daily = DailyActivity::new();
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
            transcript.models.get(&row.session).into_iter().flatten().filter_map(|(ms, model)| {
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
    add_custom_requests(&mut daily, &transcript.custom_requests, &snapshots, today, since);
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

    #[test]
    fn backfills_custom_requests_without_recounting_replays_or_desktop_totals() {
        let directory = tempfile::tempdir().unwrap();
        let project = directory.path().join("project");
        fs::create_dir(&project).unwrap();
        let day = chrono::NaiveDate::from_ymd_opt(2026, 12, 9).unwrap();
        let base = day.and_hms_opt(12, 0, 0).unwrap().and_local_timezone(Local).unwrap().to_utc();
        let make_record = |session, seconds, message, request, input, cache, output| {
            serde_json::json!({
                "type": "assistant",
                "sessionId": session,
                "timestamp": (base + chrono::Duration::seconds(seconds)).to_rfc3339(),
                "modelSource": "custom",
                "customProviderId": "gateway",
                "message": {"id": message, "model": "glm-5.4", "stop_reason": "tool_use", "usage": {
                    "request_id": request, "input_tokens": input, "output_tokens": output,
                    "cache_read_input_tokens": cache,
                }},
            })
        };
        let record = |time, message, request, input, cache, output| {
            make_record("mixed", time, message, request, input, cache, output)
        };
        let mut uncompleted = record(3, "stream", "uncompleted", 500, 0, 1);
        uncompleted["message"]["stop_reason"] = serde_json::Value::Null;
        let mut official = record(31, "official", "official", 999, 0, 1);
        official.as_object_mut().unwrap().remove("modelSource");
        let mut anchor = record(40, "anchor", "", 60, 20, 5);
        anchor["requestTokenAnchor"] = serde_json::json!({"requestId": "anchored"});
        let logs = [
            record(-86_400, "old", "old", 100, 80, 5),
            record(1, "earlier", "duplicate", 75, 60, 2),
            record(2, "earlier", "", 80, 60, 3),
            uncompleted,
            record(20, "covered", "covered", 445, 20, 5),
            official,
            anchor,
            record(50, "anchor-copy", "anchored", 60, 20, 5),
            record(86_400, "future", "future", 400, 0, 0),
            record(60, "", "", 500, 0, 0),
        ];
        fs::write(
            project.join("mixed.jsonl"),
            logs.iter().map(ToString::to_string).collect::<Vec<_>>().join("\n"),
        )
        .unwrap();
        let copied = make_record("fork", 70, "fork-copy", "covered", 445, 20, 5);
        fs::write(project.join("fork.jsonl"), copied.to_string()).unwrap();
        let outside =
            make_record("not-a-local-desktop-session", 70, "untracked", "untracked", 900, 0, 5);
        fs::write(project.join("not-a-local-desktop-session.jsonl"), outside.to_string()).unwrap();

        let sessions = HashSet::from(["mixed".into(), "fork".into()]);
        let snapshots = vec![UsageSnapshot {
            session: "mixed".into(),
            request_set: "billed".into(),
            start_ms: base.timestamp_millis() + 19_000,
            end_ms: base.timestamp_millis() + 23_000,
            total: 450,
        }];
        let previous = day.pred_opt().unwrap().to_string();
        let models = aggregate(snapshots, directory.path(), &sessions, &day.to_string(), &previous);
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].model_id, "glm-5.4");
        assert_eq!(
            models[0].today,
            TokenUsageDay {
                total_tokens: 598,
                input_tokens: 140,
                cached_input_tokens: 80,
                non_cached_input_tokens: 60,
                call_count: 3,
                session_count: 1,
            }
        );
        assert_eq!(models[0].history[0].day, previous);
        assert_eq!(models[0].history[0].usage.total_tokens, 105);
    }
}
