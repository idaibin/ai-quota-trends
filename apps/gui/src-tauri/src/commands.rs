use std::{
    collections::BTreeMap,
    fs,
    process::Command,
    sync::{Arc, Mutex},
};

use ai_quota_core::{
    ActivityEvent, AlertRecord, AppSettings, CollectorState, Database, DatabaseCleanupResult,
    DatabaseStats, Pace, ProviderId, ProviderProbe, ProviderQuota, QuotaSnapshot,
    SharedCollectorState, TokenActivity, TrendPoint, UsageSpeeds, calculate_consumed,
    calculate_pace, calculate_speeds,
};
use chrono::{Duration, Local, Utc};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_autostart::ManagerExt;

use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardData {
    snapshot: QuotaSnapshot,
    reset_credits_available: Option<i64>,
    reset_credit_expires_at: Option<i64>,
    history: Vec<TrendPoint>,
    week_history: Vec<TrendPoint>,
    heatmap: Vec<UsageHeatmapDay>,
    consumed_percent: f64,
    speeds: UsageSpeeds,
    pace: Pace,
    collector: CollectorState,
    token_activity: TokenActivity,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct UsageHeatmapDay {
    day_start: i64,
    consumed_percent: f64,
}

fn build_usage_heatmap(history: &[TrendPoint], since: i64) -> Vec<UsageHeatmapDay> {
    let mut days = BTreeMap::<i64, f64>::new();
    for pair in history.windows(2) {
        let [previous, current] = pair else { continue };
        if current.timestamp < since {
            continue;
        }
        let consumed = current.used_percent - previous.used_percent;
        if consumed > 0.0 {
            *days.entry(current.timestamp.div_euclid(86_400) * 86_400).or_default() += consumed;
        }
    }
    days.into_iter()
        .map(|(day_start, consumed_percent)| UsageHeatmapDay { day_start, consumed_percent })
        .collect()
}

fn settings_side_effects(previous: &AppSettings, current: &AppSettings) -> (bool, bool) {
    let reload_collector = previous.poll_interval_seconds != current.poll_interval_seconds;
    let update_autolaunch = previous.launch_at_login != current.launch_at_login;
    (reload_collector, update_autolaunch)
}

fn enabled_quota_probes(
    probes: &[ProviderProbe],
    enabled_provider_ids: &[ProviderId],
) -> Vec<ProviderProbe> {
    probes
        .iter()
        .filter(|probe| {
            matches!(
                probe.id,
                ProviderId::Zcode
                    | ProviderId::Qoder
                    | ProviderId::QoderCn
                    | ProviderId::Antigravity
            ) && enabled_provider_ids.contains(&probe.id)
        })
        .cloned()
        .collect()
}

fn provider_probe_inputs(database: &Database) -> Result<(String, Vec<ProviderId>), String> {
    let settings = database.load_settings().map_err(|error| error.to_string())?;
    Ok((settings.codex_path.trim().to_owned(), settings.enabled_provider_ids))
}

fn dashboard(
    database_handle: &Arc<Mutex<Database>>,
    collector_state: &SharedCollectorState,
) -> Result<DashboardData, String> {
    let now = Utc::now().timestamp();
    let database = database_handle.lock().map_err(|_| "database lock poisoned".to_owned())?;
    let snapshot = database
        .latest_any_snapshot()
        .map_err(|error| error.to_string())?
        .unwrap_or_else(|| QuotaSnapshot {
            limit_id: "codex".into(),
            limit_name: Some("Codex".into()),
            created_at: now,
            windows: Vec::new(),
        });
    let reset_credits_available =
        database.latest_reset_credits_available().map_err(|error| error.to_string())?;
    let reset_credit_expires_at =
        database.latest_reset_credit_expires_at().map_err(|error| error.to_string())?;
    let mut history = snapshot
        .windows
        .first()
        .map(|window| database.history(&snapshot.limit_id, window.window_minutes, now - 86_400))
        .transpose()
        .map_err(|error| error.to_string())?
        .unwrap_or_default();
    let mut week_history = snapshot
        .windows
        .first()
        .map(|window| database.history(&snapshot.limit_id, window.window_minutes, now - 7 * 86_400))
        .transpose()
        .map_err(|error| error.to_string())?
        .unwrap_or_default();
    let heatmap_since = now - 168 * 86_400;
    let heatmap_history = snapshot
        .windows
        .first()
        .map(|window| database.history(&snapshot.limit_id, window.window_minutes, heatmap_since))
        .transpose()
        .map_err(|error| error.to_string())?
        .unwrap_or_default();
    let heatmap = build_usage_heatmap(&heatmap_history, heatmap_since);
    if let Some(window) = snapshot.windows.first() {
        if history.last().is_none_or(|point| point.timestamp < now) {
            history.push(TrendPoint { timestamp: now, used_percent: window.used_percent });
        }
        if week_history.last().is_none_or(|point| point.timestamp < now) {
            week_history.push(TrendPoint { timestamp: now, used_percent: window.used_percent });
        }
    }
    let speeds = calculate_speeds(&history, now);
    let consumed_percent = calculate_consumed(&history);
    let pace = snapshot.windows.first().map(|window| calculate_pace(window, now)).unwrap_or(Pace {
        time_progress: 0.0,
        usage_progress: 0.0,
        status: ai_quota_core::PaceStatus::Normal,
    });
    let collector =
        collector_state.read().map_err(|_| "collector state lock poisoned".to_owned())?.clone();
    drop(database);
    let token_activity = build_token_activity(database_handle)?;
    Ok(DashboardData {
        snapshot,
        reset_credits_available,
        reset_credit_expires_at,
        history,
        week_history,
        heatmap,
        consumed_percent,
        speeds,
        pace,
        collector,
        token_activity,
    })
}

fn build_token_activity(database_handle: &Arc<Mutex<Database>>) -> Result<TokenActivity, String> {
    let database = database_handle.lock().map_err(|_| "database lock poisoned".to_owned())?;
    let today = Local::now().date_naive();
    let enabled_provider_ids =
        database.load_settings().map_err(|error| error.to_string())?.enabled_provider_ids;
    let mut token_activity = database
        .token_activity(
            &today.format("%Y-%m-%d").to_string(),
            &(today - Duration::days(89)).format("%Y-%m-%d").to_string(),
        )
        .map_err(|error| error.to_string())?;
    drop(database);
    let mut additional_models = Vec::new();
    if enabled_provider_ids.contains(&ai_quota_core::ProviderId::Zcode)
        && let Ok(zcode_models) = ai_quota_core::read_zcode_model_activity(
            &today.format("%Y-%m-%d").to_string(),
            &(today - Duration::days(89)).format("%Y-%m-%d").to_string(),
        )
    {
        additional_models.extend(zcode_models);
    }
    if enabled_provider_ids.contains(&ai_quota_core::ProviderId::Claude)
        && let Ok(claude_models) = ai_quota_core::read_claude_model_activity(
            &today.format("%Y-%m-%d").to_string(),
            &(today - Duration::days(89)).format("%Y-%m-%d").to_string(),
        )
    {
        additional_models.extend(claude_models);
    }
    if enabled_provider_ids.contains(&ai_quota_core::ProviderId::Antigravity)
        && let Ok(antigravity_models) = ai_quota_core::read_antigravity_model_activity(
            &today.format("%Y-%m-%d").to_string(),
            &(today - Duration::days(89)).format("%Y-%m-%d").to_string(),
        )
    {
        additional_models.extend(antigravity_models);
    }
    if enabled_provider_ids.contains(&ProviderId::Qoder)
        && let Ok(usage) = ai_quota_core::read_qoder_model_activity(
            &today.format("%Y-%m-%d").to_string(),
            &(today - Duration::days(89)).format("%Y-%m-%d").to_string(),
        )
    {
        additional_models.extend(usage);
    }
    token_activity
        .rebuild_from_models_with(additional_models, &today.format("%Y-%m-%d").to_string());
    Ok(token_activity)
}

pub(crate) async fn token_activity_from_database(
    database: Arc<Mutex<Database>>,
) -> Result<TokenActivity, String> {
    tauri::async_runtime::spawn_blocking(move || build_token_activity(&database))
        .await
        .map_err(|error| format!("token activity task failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::{build_usage_heatmap, enabled_quota_probes, settings_side_effects};
    use ai_quota_core::{
        AppSettings, Database, ProviderId, ProviderProbe, ProviderProbeStatus, TrendPoint,
    };

    #[tokio::test]
    async fn refresh_waits_for_a_new_completion_even_when_the_quota_is_unchanged() {
        let refresh = tokio::sync::Notify::new();
        let (finished, completion) = tokio::sync::watch::channel(Some(Ok(())));
        finished.send_replace(Some(Ok(())));
        let mut wait = Box::pin(super::wait_for_collection(
            &refresh,
            completion,
            std::time::Duration::from_secs(1),
        ));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(1), &mut wait).await.is_err()
        );
        refresh.notified().await;
        finished.send_replace(Some(Ok(())));
        assert_eq!(wait.await, Ok(()));
    }

    #[tokio::test]
    async fn refresh_reports_failure_and_has_a_bounded_wait() {
        let refresh = tokio::sync::Notify::new();
        let (finished, completion) = tokio::sync::watch::channel(None);
        let fail = async {
            refresh.notified().await;
            finished.send_replace(Some(Err("offline".to_owned())));
        };
        let (result, ()) = tokio::join!(
            super::wait_for_collection(
                &refresh,
                completion.clone(),
                std::time::Duration::from_secs(1)
            ),
            fail
        );
        assert_eq!(result, Err("offline".to_owned()));
        assert_eq!(
            super::wait_for_collection(&refresh, completion, std::time::Duration::from_millis(1))
                .await,
            Err("quota refresh timed out".to_owned())
        );
    }

    fn probe(id: ProviderId, quota_collection_supported: bool) -> ProviderProbe {
        ProviderProbe {
            id,
            display_name: "test provider",
            command_name: "test",
            executable_path: None,
            version: None,
            status: ProviderProbeStatus::Missing,
            quota_collection_supported,
            support_note: "test",
        }
    }

    #[test]
    fn heatmap_aggregates_real_consumption_by_utc_day_and_ignores_resets() {
        let day = 20_000 * 86_400;
        let history = [
            TrendPoint { timestamp: day - 60, used_percent: 10.0 },
            TrendPoint { timestamp: day + 60, used_percent: 13.0 },
            TrendPoint { timestamp: day + 120, used_percent: 17.5 },
            TrendPoint { timestamp: day + 180, used_percent: 1.0 },
            TrendPoint { timestamp: day + 86_400 + 60, used_percent: 3.0 },
        ];

        assert_eq!(
            build_usage_heatmap(&history, day),
            [
                super::UsageHeatmapDay { day_start: day, consumed_percent: 7.5 },
                super::UsageHeatmapDay { day_start: day + 86_400, consumed_percent: 2.0 },
            ]
        );
    }

    #[test]
    fn poll_interval_change_reloads_only_the_collector() {
        let previous = AppSettings::default();
        let current = AppSettings { poll_interval_seconds: 1_800, ..previous.clone() };

        assert_eq!(settings_side_effects(&previous, &current), (true, false));
    }

    #[test]
    fn disabled_provider_probe_is_not_selected_for_quota_reads() {
        let probes = [probe(ProviderId::QoderCn, true), probe(ProviderId::Antigravity, true)];

        let selected = enabled_quota_probes(&probes, &[ProviderId::QoderCn]);

        assert_eq!(
            selected.iter().map(|probe| probe.id).collect::<Vec<_>>(),
            [ProviderId::QoderCn]
        );
    }

    #[test]
    fn enabled_quota_provider_is_selected_to_return_its_typed_failure() {
        let probes = [probe(ProviderId::QoderCn, false), probe(ProviderId::Antigravity, true)];

        let selected =
            enabled_quota_probes(&probes, &[ProviderId::QoderCn, ProviderId::Antigravity]);

        assert_eq!(
            selected.iter().map(|probe| probe.id).collect::<Vec<_>>(),
            [ProviderId::QoderCn, ProviderId::Antigravity]
        );
    }

    #[test]
    fn codex_and_claude_probes_produce_no_quota_reads() {
        let probes = [probe(ProviderId::Codex, false), probe(ProviderId::Claude, false)];
        let selected = enabled_quota_probes(&probes, &[ProviderId::Codex, ProviderId::Claude]);

        assert!(ai_quota_core::read_provider_quotas(&selected).is_empty());
    }

    #[test]
    fn provider_probe_inputs_keep_the_persisted_codex_override() {
        let database = Database::open_in_memory().unwrap();
        let settings = AppSettings {
            codex_path: "  /tmp/custom-codex  ".to_owned(),
            ..AppSettings::default()
        };
        database.save_settings(&settings).unwrap();

        let (codex_path, enabled_provider_ids) = super::provider_probe_inputs(&database).unwrap();

        assert_eq!(codex_path, "/tmp/custom-codex");
        assert_eq!(enabled_provider_ids, settings.enabled_provider_ids);
    }
}

async fn dashboard_from_state(state: &AppState) -> Result<DashboardData, String> {
    let database = Arc::clone(&state.database);
    let collector_state = Arc::clone(&state.collector_state);
    tauri::async_runtime::spawn_blocking(move || dashboard(&database, &collector_state))
        .await
        .map_err(|error| format!("dashboard task failed: {error}"))?
}

#[tauri::command]
pub async fn get_dashboard(state: State<'_, AppState>) -> Result<DashboardData, String> {
    dashboard_from_state(&state).await
}

#[tauri::command]
pub async fn refresh_quota(state: State<'_, AppState>) -> Result<DashboardData, String> {
    wait_for_collection(
        &state.collector_refresh,
        state.collector_refresh_completion.clone(),
        std::time::Duration::from_secs(20),
    )
    .await?;
    dashboard_from_state(&state).await
}

async fn wait_for_collection(
    refresh: &tokio::sync::Notify,
    mut completion: tokio::sync::watch::Receiver<Option<Result<(), String>>>,
    timeout: std::time::Duration,
) -> Result<(), String> {
    completion.borrow_and_update();
    refresh.notify_one();
    tokio::time::timeout(timeout, completion.changed())
        .await
        .map_err(|_| "quota refresh timed out".to_owned())?
        .map_err(|_| "quota collector stopped".to_owned())?;
    completion.borrow_and_update().clone().ok_or("quota refresh result missing")?
}

#[tauri::command]
pub fn get_activity(state: State<'_, AppState>) -> Result<Vec<ActivityEvent>, String> {
    state
        .database
        .lock()
        .map_err(|_| "database lock poisoned".to_owned())?
        .recent_events(200)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_alerts(state: State<'_, AppState>) -> Result<Vec<AlertRecord>, String> {
    state
        .database
        .lock()
        .map_err(|_| "database lock poisoned".to_owned())?
        .recent_alerts(100)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state
        .database
        .lock()
        .map_err(|_| "database lock poisoned".to_owned())?
        .load_settings()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn list_providers(state: State<'_, AppState>) -> Result<Vec<ProviderProbe>, String> {
    let (codex_path, settings) = {
        let database = state.database.lock().map_err(|_| "database lock poisoned".to_owned())?;
        let settings = database.load_settings().map_err(|error| error.to_string())?;
        (settings.codex_path.trim().to_owned(), settings)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut probes = ai_quota_core::probe_providers_with_codex_path(&codex_path);
        let order = settings.ordered_provider_ids();
        probes
            .sort_by_key(|probe| order.iter().position(|&id| id == probe.id).unwrap_or(usize::MAX));
        probes
    })
    .await
    .map_err(|error| format!("provider probe task failed: {error}"))
}

#[tauri::command]
pub async fn list_provider_quotas(
    state: State<'_, AppState>,
) -> Result<Vec<ProviderQuota>, String> {
    let (enabled_provider_ids, codex_path) = {
        let database = state.database.lock().map_err(|_| "database lock poisoned".to_owned())?;
        let (codex_path, enabled_provider_ids) = provider_probe_inputs(&database)?;
        (enabled_provider_ids, codex_path)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let probes = ai_quota_core::probe_providers_with_codex_path(&codex_path);
        let probes = enabled_quota_probes(&probes, &enabled_provider_ids);
        ai_quota_core::read_provider_quotas(&probes)
    })
    .await
    .map_err(|error| format!("provider quota task failed: {error}"))
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    settings.validate().map_err(str::to_owned)?;
    let (reload_collector, update_autolaunch) = {
        let database = state.database.lock().map_err(|_| "database lock poisoned".to_owned())?;
        let previous = database.load_settings().map_err(|error| error.to_string())?;
        database.save_settings(&settings).map_err(|error| error.to_string())?;
        database
            .apply_retention(Utc::now().timestamp(), settings.retention_days)
            .map_err(|error| error.to_string())?;
        settings_side_effects(&previous, &settings)
    };
    if reload_collector {
        state.collector_reload.notify_one();
    }
    if update_autolaunch {
        let autolaunch = app.autolaunch();
        if settings.launch_at_login { autolaunch.enable() } else { autolaunch.disable() }
            .map_err(|error| error.to_string())?;
    }
    let _ = app.emit("settings-updated", &settings);
    Ok(settings)
}

#[tauri::command]
pub fn export_data(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let csv = state
        .database
        .lock()
        .map_err(|_| "database lock poisoned".to_owned())?
        .export_csv()
        .map_err(|error| error.to_string())?;
    let export_dir = state.data_dir.join("exports");
    fs::create_dir_all(&export_dir).map_err(|error| error.to_string())?;
    let path =
        export_dir.join(format!("ai-quota-trends-{}.csv", Utc::now().format("%Y%m%d-%H%M%S")));
    fs::write(&path, csv).map_err(|error| error.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn open_data_folder(state: State<'_, AppState>) -> Result<(), String> {
    Command::new("open").arg(&state.data_dir).spawn().map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_database_stats(state: State<'_, AppState>) -> Result<DatabaseStats, String> {
    state
        .database
        .lock()
        .map_err(|_| "database lock poisoned".to_owned())?
        .storage_stats()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn cleanup_database(state: State<'_, AppState>) -> Result<DatabaseCleanupResult, String> {
    let database = state.database.lock().map_err(|_| "database lock poisoned".to_owned())?;
    let settings = database.load_settings().map_err(|error| error.to_string())?;
    database
        .cleanup_database(Utc::now().timestamp(), settings.retention_days)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn reset_local_data(state: State<'_, AppState>) -> Result<DatabaseCleanupResult, String> {
    state
        .database
        .lock()
        .map_err(|_| "database lock poisoned".to_owned())?
        .reset_local_data()
        .map_err(|error| error.to_string())
}
