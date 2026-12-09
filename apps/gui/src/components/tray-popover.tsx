import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  AppSettings,
  DashboardData,
  ProviderId,
  ProviderProbe,
  ProviderQuota,
  QuotaWindow,
} from "../types";
import { isTauriRuntime } from "../api/quota-api";
import { isStaleProviderQuota } from "../utils/provider-quotas";
import { TokenActivityCard } from "./token-activity-card";

const providerFallbacks: ProviderProbe[] = [
  {
    id: "codex",
    displayName: "Codex",
    commandName: "codex",
    executablePath: null,
    version: null,
    status: "missing",
    quotaCollectionSupported: true,
    supportNote: "正在等待额度数据",
  },
  {
    id: "zcode",
    displayName: "ZCode",
    commandName: "zcode",
    executablePath: null,
    version: null,
    status: "missing",
    quotaCollectionSupported: true,
    supportNote: "账户 5 小时与周额度及本地 Token 明细已接入",
  },
  {
    id: "claude",
    displayName: "Claude CLI",
    commandName: "claude",
    executablePath: null,
    version: null,
    status: "missing",
    quotaCollectionSupported: false,
    supportNote: "本地 Token 明细已接入",
  },
  {
    id: "qoder",
    displayName: "Qoder",
    commandName: "Qoder",
    executablePath: null,
    version: null,
    status: "missing",
    quotaCollectionSupported: false,
    supportNote: "本地 Token 用量",
  },
  {
    id: "qoder-cn",
    displayName: "Qoder 国内版",
    commandName: "qoder",
    executablePath: null,
    version: null,
    status: "missing",
    quotaCollectionSupported: true,
    supportNote: "正在读取本地额度",
  },
  {
    id: "antigravity",
    displayName: "Antigravity",
    commandName: "agy",
    executablePath: null,
    version: null,
    status: "missing",
    quotaCollectionSupported: true,
    supportNote: "正在读取本地额度",
  },
];
const PROVIDER_ORDER: ProviderId[] = [
  "codex",
  "zcode",
  "claude",
  "qoder",
  "qoder-cn",
  "antigravity",
];

const formatCompactDuration = (totalMinutes: number) => {
  if (totalMinutes >= 24 * 60) {
    const days = Math.floor(totalMinutes / (24 * 60));
    const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
    return hours > 0 ? `${days}天${hours}小时` : `${days}天`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (hours > 0) parts.push(`${hours}小时`);
  parts.push(`${minutes}分`);
  return parts.join("");
};

export const formatResetCountdown = (resetAt: number | null, now: number) => {
  if (!resetAt) return "待更新";
  const totalMinutes = Math.max(0, Math.ceil((resetAt - now) / 60));
  return formatCompactDuration(totalMinutes);
};

export const formatQuotaPercent = (remainingPercent: number | null) => {
  if (remainingPercent == null || !Number.isFinite(remainingPercent)) return "--";
  return `${displayQuotaPercent(remainingPercent)}%`;
};

export const formatCompactNumber = (value: number) => {
  if (Math.abs(value) < 10_000) return value.toLocaleString("zh-CN");
  return `${Number((value / 10_000).toFixed(2))}万`;
};

const displayQuotaPercent = (remainingPercent: number) => {
  const bounded = Math.max(0, Math.min(100, remainingPercent));
  const digits = Math.abs(bounded - Math.round(bounded)) < 0.05 ? 0 : 1;
  return Number(bounded.toFixed(digits));
};

const quotaStatusClass = (displayedRemainingPercent: number) =>
  displayedRemainingPercent <= 10
    ? " tray-quota-status--danger"
    : displayedRemainingPercent <= 20
      ? " tray-quota-status--warning"
      : "";

type QuotaWindowRowProps = {
  ariaLabel: string;
  label: string;
  remainingPercent: number;
  refreshDuration: string | null;
  windowKind: AntigravityWindowKind;
  metadata?: string | null;
  title?: string;
};

const QuotaWindowRow = ({
  ariaLabel,
  label,
  remainingPercent,
  refreshDuration,
  windowKind,
  metadata = null,
  title,
}: QuotaWindowRowProps) => {
  const remaining = boundedPercent(remainingPercent);
  const displayedRemaining = displayQuotaPercent(remaining);
  return (
    <div
      className={`tray-quota-window-row tray-quota-window-row--${windowKind}${quotaStatusClass(displayedRemaining)}`}
      aria-label={`${ariaLabel} 额度`}
      title={title}
    >
      <div className="tray-quota-window-identity">
        <span className="tray-quota-window-label">{label}</span>
        {refreshDuration ? (
          <span className="tray-quota-duration" aria-label={`${refreshDuration}后刷新`}>
            {refreshDuration}
          </span>
        ) : null}
        {metadata ? <span className="tray-quota-meta">{metadata}</span> : null}
      </div>
      <div className="tray-quota-meter tray-quota-meter--window">
        <div
          className="tray-quota-track tray-quota-track--window"
          role="progressbar"
          aria-label={`${ariaLabel}剩余额度`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={remaining}
        >
          <span style={{ width: `${remaining}%` }} />
        </div>
        <b className="tray-quota-percent">{formatQuotaPercent(remaining)}</b>
      </div>
    </div>
  );
};

export const formatRefreshDuration = (seconds: number | null) => {
  if (seconds == null) return null;
  const totalMinutes = Math.max(0, Math.floor(seconds / 60));
  return formatCompactDuration(totalMinutes);
};

export const formatQuotaPoolName = (providerId: string, name: string) => {
  const source = providerId === "qoder" ? "qoder-cn" : providerId;
  const names: Record<string, string> = {
    "qoder-cn:Plan Credits": "套餐额度",
    "qoder-cn:Add-on Credits": "加购额度",
    "qoder-cn:Org Resource Package": "组织资源包",
    "antigravity:GEMINI MODELS": "Gemini 模型",
    "antigravity:CLAUDE AND GPT MODELS": "Claude 与 GPT 模型",
    "antigravity:GEMINI MODELS · Weekly Limit Remaining": "Gemini · 每周",
    "antigravity:GEMINI MODELS · Five Hour Limit Remaining": "Gemini · 5小时",
    "antigravity:CLAUDE AND GPT MODELS · Weekly Limit Remaining": "Claude 与 GPT · 每周",
    "antigravity:CLAUDE AND GPT MODELS · Five Hour Limit Remaining": "Claude 与 GPT · 5小时",
  };
  return names[`${source}:${name}`] ?? name;
};

type AntigravityWindowKind = "weekly" | "five-hour" | "unknown";

const quotaWindowOrder: Record<AntigravityWindowKind, number> = {
  "five-hour": 0,
  weekly: 1,
  unknown: 2,
};

const formatAntigravityGroupName = (name: string) => {
  const normalized = name.trim().toUpperCase();
  if (normalized === "GEMINI MODELS") return "AGY · Google";
  if (normalized === "CLAUDE AND GPT MODELS") return "AGY · Claude";
  const withoutModels = name
    .trim()
    .replace(/\s+MODELS$/i, "")
    .trim();
  return withoutModels || name.trim() || "Antigravity";
};

const formatAntigravityWindow = (
  name: string = "",
): {
  groupKey: string;
  groupLabel: string;
  windowKind: AntigravityWindowKind;
  windowLabel: string;
} => {
  const safeName = name ?? "";
  const separatorIndex = safeName.indexOf(" · ");
  const groupName =
    separatorIndex >= 0 ? safeName.slice(0, separatorIndex).trim() : safeName.trim();
  const windowName = separatorIndex >= 0 ? safeName.slice(separatorIndex + 3).trim() : "";
  const normalizedWindow = windowName.toLowerCase();
  const windowKind: AntigravityWindowKind =
    normalizedWindow.includes("weekly") || windowName.includes("每周")
      ? "weekly"
      : normalizedWindow.includes("five hour") ||
          normalizedWindow.includes("five-hour") ||
          windowName.includes("5小时")
        ? "five-hour"
        : "unknown";
  const windowLabel =
    windowKind === "weekly"
      ? "每周"
      : windowKind === "five-hour"
        ? "5小时"
        : windowName || "未知窗口";
  return {
    groupKey: groupName || safeName,
    groupLabel: formatAntigravityGroupName(groupName),
    windowKind,
    windowLabel,
  };
};

export const groupAntigravityQuotaPools = (pools: ProviderQuota["pools"] = []) => {
  const groups = new Map<
    string,
    {
      key: string;
      rawGroupName: string;
      label: string;
      models: string[];
      pools: Array<{
        index: number;
        pool: ProviderQuota["pools"][number];
        windowKind: AntigravityWindowKind;
        windowLabel: string;
      }>;
    }
  >();

  (pools ?? []).forEach((pool, index) => {
    if (!pool) return;
    const window = formatAntigravityWindow(pool.name);
    const group = groups.get(window.groupKey) ?? {
      key: window.groupKey || `group-${index}`,
      rawGroupName: window.groupKey,
      label: window.groupLabel,
      models: [],
      pools: [],
    };
    group.models = [...new Set([...(group.models ?? []), ...(pool.models ?? [])])];
    group.pools.push({
      index,
      pool,
      windowKind: window.windowKind,
      windowLabel: window.windowLabel,
    });
    groups.set(window.groupKey, group);
  });

  return [...groups.values()].map((group) => ({
    ...group,
    pools: [...group.pools].sort(
      (left, right) => quotaWindowOrder[left.windowKind] - quotaWindowOrder[right.windowKind],
    ),
  }));
};

const boundedPercent = (value: number) => Math.max(0, Math.min(100, value));

const StaleQuotaBadge = ({ quota, now }: { quota: ProviderQuota; now: number }) => {
  if (!isStaleProviderQuota(quota, now)) return null;
  return (
    <span
      className="tray-quota-meta tray-quota-meta--stale"
      title={quota.message ? `最近一次拉取失败：${quota.message}` : "数据过期"}
    >
      数据过期
    </span>
  );
};

export const hasFiniteRemaining = (pool: ProviderQuota["pools"][number]) =>
  pool != null && pool.remainingPercent != null && Number.isFinite(pool.remainingPercent);

function formatQoderQuotaSummary(quota: ProviderQuota | undefined) {
  if (quota?.status !== "available") return null;

  const usedPools = (quota.pools ?? []).filter(
    (pool) => pool.used != null && Number.isFinite(pool.used) && pool.used >= 0,
  );
  const complete = usedPools.find(
    (pool) =>
      pool.total != null &&
      Number.isFinite(pool.total) &&
      pool.total > 0 &&
      hasFiniteRemaining(pool),
  );
  const used = (complete ?? usedPools[0])?.used?.toLocaleString("zh-CN");
  if (used == null) return null;

  const cycle = quota.expiresAtEpoch;
  const cycleDate =
    cycle != null && Number.isFinite(cycle)
      ? new Intl.DateTimeFormat("zh-CN", {
          month: "long",
          day: "numeric",
        }).format(cycle * 1_000)
      : null;
  const amount = complete
    ? `${used} / ${complete.total?.toLocaleString("zh-CN")} Credits · 余 ${formatQuotaPercent(complete.remainingPercent)}`
    : `${used} Credits`;
  const details = `已用 ${amount}`;
  return {
    text: cycleDate ? `${amount} · ${cycleDate}` : amount,
    title: cycleDate ? `${details} · 周期至 ${cycleDate}` : details,
  };
}

export const hasVisibleCodexQuota = (quotaWindow: QuotaWindow | undefined) =>
  quotaWindow != null && Number.isFinite(quotaWindow.usedPercent);

export const hasVisibleLocalQuota = (
  providerQuota: ProviderQuota | undefined,
  enabled: boolean,
  loading: boolean,
) =>
  enabled &&
  !loading &&
  providerQuota?.status === "available" &&
  (providerQuota.pools ?? []).some(hasFiniteRemaining);

export const shouldRenderQuotaProvider = ({
  providerId,
  quotaWindow,
  providerQuota,
  enabled,
  loading,
}: {
  providerId: ProviderId;
  quotaWindow: QuotaWindow | undefined;
  providerQuota: ProviderQuota | undefined;
  enabled: boolean;
  loading: boolean;
}) => {
  if (providerId === "codex") return enabled && hasVisibleCodexQuota(quotaWindow);
  return hasVisibleLocalQuota(providerQuota, enabled, loading);
};

export const TRAY_WIDTH = 338;
export const TRAY_INITIAL_HEIGHT = 500;
const TRAY_CONTENT_INSET = 24;
const TRAY_WINDOW_BORDER = 2;

export const calculateTrayHeight = ({
  providerStackHeight,
  tokenSectionHeight,
}: {
  providerStackHeight: number;
  tokenSectionHeight: number;
}) => {
  const stackHeight = Math.max(0, providerStackHeight);
  const tokenHeight = Math.max(0, tokenSectionHeight);
  const providerSpacing = stackHeight > 0 ? 1 + 8 * 2 : 0;
  return Math.ceil(
    TRAY_WINDOW_BORDER + TRAY_CONTENT_INSET + stackHeight + providerSpacing + tokenHeight,
  );
};

type TrayResizeObserver = Pick<ResizeObserver, "observe" | "disconnect">;
type TrayResizeObserverConstructor = new (callback: () => void) => TrayResizeObserver;

export const observeTrayContentResize = (
  elements: Array<Element | null>,
  onResize: () => void,
  Observer: TrayResizeObserverConstructor = ResizeObserver,
) => {
  const observer = new Observer(onResize);
  elements.forEach((element) => {
    if (element) observer.observe(element);
  });
  onResize();
  return () => observer.disconnect();
};

export function TrayPopover({
  data,
  settings,
  providers,
  providerQuotas = [],
  providerQuotasLoading = false,
  appearance = "dark",
}: {
  data: DashboardData;
  settings: AppSettings;
  providers: ProviderProbe[];
  providerQuotas?: ProviderQuota[];
  providerQuotasLoading?: boolean;
  appearance?: "light" | "dark";
}) {
  const quotaWindow = data?.snapshot?.windows?.[0];
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1_000));
  const usageStackRef = useRef<HTMLElement>(null);
  const tokenSectionRef = useRef<HTMLElement>(null);
  const requestedHeightRef = useRef<number | null>(null);

  const providerOrder = useMemo(
    () =>
      settings?.providerOrder && settings.providerOrder.length > 0
        ? settings.providerOrder
        : PROVIDER_ORDER,
    [settings?.providerOrder],
  );

  const isProviderDisplaying = (providerId: string) => {
    const typedId = providerId as ProviderId;
    const mode = settings?.providerModes?.[typedId] ?? "collect_and_display";
    return mode === "collect_and_display" && (settings?.enabledProviderIds ?? []).includes(typedId);
  };

  const visibleProviders = useMemo(
    () =>
      providerOrder.flatMap((providerId) => {
        const provider =
          providers.find((candidate) => candidate.id === providerId) ??
          providerFallbacks.find((candidate) => candidate.id === providerId);
        return provider ? [provider] : [];
      }),
    [providerOrder, providers],
  );
  const quotasByProvider = useMemo(
    () => new Map((providerQuotas ?? []).map((quota) => [quota.id, quota])),
    [providerQuotas],
  );
  const qoderQuota = quotasByProvider.get("qoder");
  const qoderSummary = formatQoderQuotaSummary(qoderQuota);
  const visibleUsageProviders = visibleProviders
    .filter((provider) => isProviderDisplaying(provider.id))
    .filter((provider) =>
      provider.id === "qoder"
        ? qoderSummary !== null
        : shouldRenderQuotaProvider({
            providerId: provider.id,
            quotaWindow,
            providerQuota: quotasByProvider.get(provider.id),
            enabled: true,
            loading: providerQuotasLoading,
          }),
    );

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1_000)), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useLayoutEffect(() => {
    if (!isTauriRuntime()) return;
    const currentWindow = getCurrentWindow();
    const resizeToContent = () => {
      const nextHeight = calculateTrayHeight({
        providerStackHeight: usageStackRef.current?.scrollHeight ?? 0,
        tokenSectionHeight: tokenSectionRef.current?.scrollHeight ?? 0,
      });
      if (!Number.isFinite(nextHeight) || nextHeight <= 0) return;
      if (
        requestedHeightRef.current != null &&
        Math.abs(nextHeight - requestedHeightRef.current) < 2
      ) {
        return;
      }
      requestedHeightRef.current = nextHeight;
      void Promise.all([currentWindow.outerSize(), currentWindow.scaleFactor()])
        .then(([size, scale]) => {
          const currentHeight = Math.round(size.height / (scale || 1));
          if (Math.abs(currentHeight - nextHeight) >= 2) {
            return currentWindow.setSize(new LogicalSize(TRAY_WIDTH, nextHeight));
          }
        })
        .catch(() => {
          requestedHeightRef.current = null;
        });
    };
    window.addEventListener("aqt-tray-shown", resizeToContent);
    let unlistenTrayShown: (() => void) | undefined;
    void currentWindow.listen("tray-shown", resizeToContent).then((unlisten: () => void) => {
      unlistenTrayShown = unlisten;
    });
    const disconnect = observeTrayContentResize(
      [usageStackRef.current, tokenSectionRef.current],
      resizeToContent,
    );
    return () => {
      window.removeEventListener("aqt-tray-shown", resizeToContent);
      if (unlistenTrayShown) unlistenTrayShown();
      disconnect();
    };
  }, [data, now, providerQuotasLoading, quotaWindow, visibleUsageProviders]);

  return (
    <div className="tray-popover">
      <main className="tray-content">
        {visibleUsageProviders.length > 0 ? (
          <>
            <section ref={usageStackRef} className="tray-usage-stack" aria-label="工具额度与用量">
              {visibleUsageProviders.flatMap((provider) => {
                const isCodex = provider.id === "codex";
                const isAntigravity = provider.id === "antigravity";
                const isQoder = provider.id === "qoder-cn";
                const isZcode = provider.id === "zcode";
                const providerQuota = quotasByProvider.get(provider.id);

                if (provider.id === "qoder" && qoderQuota && qoderSummary) {
                  return [
                    <div
                      key={provider.id}
                      className="tray-quota-row"
                      data-provider="qoder"
                      aria-label="Qoder 额度"
                    >
                      <div className="tray-quota-identity">
                        <strong>Qoder</strong>
                        <StaleQuotaBadge quota={qoderQuota} now={now} />
                        <span className="tray-quota-meta" title={qoderSummary.title}>
                          {qoderSummary.text}
                        </span>
                      </div>
                    </div>,
                  ];
                }

                if (isCodex) {
                  const remainingPercent = boundedPercent(100 - (quotaWindow?.usedPercent ?? 0));
                  const displayedRemainingPercent = Math.round(remainingPercent);
                  const resetCountdown = formatResetCountdown(quotaWindow?.resetAt ?? null, now);
                  const statusClass = quotaStatusClass(displayedRemainingPercent);
                  return [
                    <div
                      key={provider.id}
                      className={`tray-quota-row${statusClass}`}
                      data-provider="codex"
                      aria-label={`${provider.displayName} 额度`}
                    >
                      <div className="tray-quota-header">
                        <div className="tray-quota-identity">
                          <strong>Codex</strong>
                          {quotaWindow?.resetAt && resetCountdown !== "待更新" ? (
                            <span
                              className="tray-quota-duration"
                              aria-label={`${resetCountdown}后重置`}
                            >
                              {resetCountdown}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="tray-quota-meter">
                        <div
                          className="tray-quota-track"
                          role="progressbar"
                          aria-label="Codex 剩余额度"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={remainingPercent ?? 0}
                        >
                          <span style={{ width: `${remainingPercent ?? 0}%` }} />
                        </div>
                        <b className="tray-quota-percent">{displayedRemainingPercent}%</b>
                      </div>
                    </div>,
                  ];
                }

                if (isZcode && providerQuota) {
                  const pools = (providerQuota.pools ?? []).filter(hasFiniteRemaining);
                  pools.sort((left, right) => {
                    const leftKind = left.name === "5小时" ? "five-hour" : "weekly";
                    const rightKind = right.name === "5小时" ? "five-hour" : "weekly";
                    return quotaWindowOrder[leftKind] - quotaWindowOrder[rightKind];
                  });
                  if (pools.length === 0) return [];
                  return [
                    <div
                      key={provider.id}
                      className="tray-quota-group"
                      data-provider="zcode"
                      aria-label="ZCode 额度"
                    >
                      <div className="tray-quota-group-header">
                        <strong>ZCode</strong>
                        <StaleQuotaBadge quota={providerQuota} now={now} />
                      </div>
                      <div className="tray-quota-window-list">
                        {pools.map((pool) => {
                          const windowKind = pool.name === "5小时" ? "five-hour" : "weekly";
                          const refreshDuration = formatRefreshDuration(pool.refreshAfterSeconds);
                          const points =
                            pool.used != null && pool.total != null
                              ? `${formatCompactNumber(pool.used)} / ${formatCompactNumber(pool.total)}`
                              : null;
                          return (
                            <QuotaWindowRow
                              key={pool.name}
                              ariaLabel={`ZCode ${pool.name}`}
                              label={pool.name}
                              remainingPercent={pool.remainingPercent ?? 0}
                              refreshDuration={refreshDuration}
                              windowKind={windowKind}
                              metadata={points}
                            />
                          );
                        })}
                      </div>
                    </div>,
                  ];
                }

                if (isAntigravity && providerQuota) {
                  return groupAntigravityQuotaPools(
                    (providerQuota.pools ?? []).filter(hasFiniteRemaining),
                  ).map((group) => {
                    const groupKind = group.rawGroupName?.toLowerCase().includes("gemini")
                      ? "gemini"
                      : group.rawGroupName?.toLowerCase().includes("claude")
                        ? "claude"
                        : "default";
                    return (
                      <div
                        className="tray-quota-group"
                        data-group={groupKind}
                        key={`${provider.id}:${group.key}`}
                        aria-label={`${group.label} 额度`}
                      >
                        <div className="tray-quota-group-header">
                          <strong title={(group.models ?? []).join("、") || group.rawGroupName}>
                            {group.label}
                          </strong>
                          <StaleQuotaBadge quota={providerQuota} now={now} />
                        </div>
                        <div className="tray-quota-window-list">
                          {group.pools.map(({ index, pool, windowKind, windowLabel }) => {
                            const refreshDuration = formatRefreshDuration(
                              pool?.refreshAfterSeconds ?? null,
                            );
                            return (
                              <QuotaWindowRow
                                key={`${provider.id}:${group.key}:${pool.name}:${index}`}
                                ariaLabel={`${group.label} ${windowLabel}`}
                                label={windowLabel}
                                remainingPercent={pool?.remainingPercent ?? 0}
                                refreshDuration={refreshDuration}
                                windowKind={windowKind}
                                title={pool.name}
                              />
                            );
                          })}
                        </div>
                      </div>
                    );
                  });
                }

                if (isQoder && providerQuota) {
                  const qoderPool = (providerQuota.pools ?? []).find(hasFiniteRemaining);
                  if (!qoderPool) return [];
                  const remaining = boundedPercent(qoderPool.remainingPercent ?? 0);
                  const displayedRemaining = displayQuotaPercent(remaining);
                  const statusClass = quotaStatusClass(displayedRemaining);
                  const qoderMeta = [
                    qoderPool.used != null && qoderPool.total != null
                      ? `${qoderPool.used} / ${qoderPool.total}`
                      : null,
                    providerQuota.plan,
                  ]
                    .filter(Boolean)
                    .join(" · ");

                  return [
                    <div
                      key={provider.id}
                      className={`tray-quota-row${statusClass}`}
                      data-provider="qoder-cn"
                      aria-label={`${provider.displayName} 额度`}
                    >
                      <div className="tray-quota-header">
                        <div className="tray-quota-identity">
                          <strong>{provider.displayName}</strong>
                          <StaleQuotaBadge quota={providerQuota} now={now} />
                          {qoderMeta && <span className="tray-quota-meta">{qoderMeta}</span>}
                        </div>
                      </div>
                      <div className="tray-quota-meter">
                        <div
                          className="tray-quota-track"
                          role="progressbar"
                          aria-label={`${provider.displayName} 剩余额度`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={remaining}
                        >
                          <span style={{ width: `${remaining}%` }} />
                        </div>
                        <b className="tray-quota-percent">{formatQuotaPercent(remaining)}</b>
                      </div>
                    </div>,
                  ];
                }

                return [];
              })}
            </section>
            <div className="tray-section-divider" aria-hidden="true" />
          </>
        ) : null}
        <TokenActivityCard
          activity={data.tokenActivity}
          sectionRef={tokenSectionRef}
          appearance={appearance}
          baseColor={settings.tokenHeatmapColor}
          providerOrder={providerOrder}
          isProviderDisplaying={isProviderDisplaying}
        />
      </main>
    </div>
  );
}
