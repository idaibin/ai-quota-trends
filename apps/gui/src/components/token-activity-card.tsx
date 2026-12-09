import {
  arrow,
  autoUpdate,
  flip,
  FloatingArrow,
  FloatingPortal,
  offset,
  shift,
  useDismiss,
  useFloating,
  useHover,
  useInteractions,
  useRole,
  useTransitionStyles,
} from "@floating-ui/react";
import { ActivityCalendar } from "react-activity-calendar";
import {
  cloneElement,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type Ref,
} from "react";
import type { ModelTokenActivity, TokenActivity, TokenUsageHistoryDay } from "../types";

const HEATMAP_DAYS = 90;
export const TOKEN_HEATMAP_BLOCK_SIZE = 20;
export const TOKEN_HEATMAP_BLOCK_MARGIN = 2;
export const TOKEN_MONTH_LABELS = [
  "1月",
  "2月",
  "3月",
  "4月",
  "5月",
  "6月",
  "7月",
  "8月",
  "9月",
  "10月",
  "11月",
  "12月",
] as const;
const PROVIDER_ORDER = ["codex", "zcode", "claude", "qoder", "qoder-cn", "antigravity"];
const TOKEN_SUMMARY_PROVIDER_ORDER = ["codex", "zcode", "claude", "qoder", "antigravity"];
const PROVIDER_NAMES: Record<string, string> = {
  codex: "Codex",
  zcode: "ZCode",
  claude: "Claude CLI",
  qoder: "Qoder",
  "qoder-cn": "Qoder 国内版",
  antigravity: "Antigravity",
};

export const TOKEN_HEATMAP_COLORS_DARK = [
  "#2a2540",
  "#4b3270",
  "#69469a",
  "#895cc6",
  "#b47eea",
] as const;

export const TOKEN_HEATMAP_COLORS_LIGHT = [
  "#eee8f8",
  "#ddcef4",
  "#c2a9ea",
  "#9c75dc",
  "#713bc5",
] as const;

export const TOKEN_HEATMAP_COLORS = TOKEN_HEATMAP_COLORS_DARK;

const TOKEN_TOOLTIP_COLORS_DARK = ["#9b82c9", "#aa84df", "#bb8ff0", "#cf9cff"] as const;
const TOKEN_TOOLTIP_COLORS_LIGHT = ["#7440ba", "#6730b2", "#5824a5", "#47178f"] as const;

// Mix in perceptual OKLab so the four intensity steps remain visually ordered.
export function tokenPalette(base: string, appearance: "light" | "dark"): string[] {
  const dark = appearance === "dark";
  const anchor = `color-mix(in oklab, ${base} 65%, ${dark ? "white" : "black"})`;
  const background = dark ? "#25232b" : "#f1eff3";
  return [
    background,
    ...[25, 48, 72, 100].map(
      (amount) => `color-mix(in oklab, ${anchor} ${amount}%, ${background})`,
    ),
  ];
}

export interface TokenHeatmapCell extends TokenUsageHistoryDay {
  dayOfWeek: number;
  weekIndex: number;
}

const parseDay = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date));
};

const formatDay = (date: Date) =>
  `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(
    date.getUTCDate(),
  ).padStart(2, "0")}`;

const addDays = (date: Date, amount: number) => {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + amount);
  return next;
};

export function formatTokenCountParts(value: number): { value: string; unit: string } {
  if (value >= 100_000_000) {
    return { value: (value / 100_000_000).toFixed(2), unit: "亿" };
  }
  if (value >= 10_000_000) {
    return { value: String(Math.round(value / 10_000)), unit: "万" };
  }
  if (value >= 10_000) {
    return { value: (value / 10_000).toFixed(1).replace(/\.0$/, ""), unit: "万" };
  }
  return { value: Math.round(value).toLocaleString("zh-CN"), unit: "" };
}

export function formatTokenCount(value: number): string {
  const parts = formatTokenCountParts(value);
  return `${parts.value}${parts.unit}`;
}

export function tokenHeatLevel(value: number, maximum: number): number {
  if (value <= 0 || maximum <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil(Math.sqrt(value / maximum) * 4)));
}

export function tokenTooltipColor(
  value: number,
  maximum: number,
  appearance: "light" | "dark" = "dark",
  baseColor?: string | null,
): string {
  const level = tokenHeatLevel(value, maximum);
  if (baseColor) {
    const dark = appearance === "dark";
    const anchor = `color-mix(in oklab, ${baseColor} 20%, ${dark ? "#c6c6c6" : "#555555"})`;
    return `color-mix(in oklab, ${dark ? "white" : "black"} ${level * 7}%, ${anchor})`;
  }
  const colors = appearance === "light" ? TOKEN_TOOLTIP_COLORS_LIGHT : TOKEN_TOOLTIP_COLORS_DARK;
  return colors[Math.max(0, level - 1)];
}

export function buildTokenHeatmap(
  history: TokenUsageHistoryDay[],
  todayDay: string,
): TokenHeatmapCell[] {
  const today = parseDay(todayDay);
  const start = addDays(today, -(HEATMAP_DAYS - 1));
  const startDayOfWeek = start.getUTCDay();
  const usageByDay = new Map((history ?? []).map((usage) => [usage.day, usage]));
  return Array.from({ length: HEATMAP_DAYS }, (_, index) => {
    const date = addDays(start, index);
    const day = formatDay(date);
    const usage = usageByDay.get(day);
    return {
      day,
      totalTokens: usage?.totalTokens ?? 0,
      inputTokens: usage?.inputTokens ?? 0,
      cachedInputTokens: usage?.cachedInputTokens ?? 0,
      nonCachedInputTokens: usage?.nonCachedInputTokens ?? 0,
      sessionCount: usage?.sessionCount ?? 0,
      callCount: usage?.callCount ?? 0,
      dayOfWeek: date.getUTCDay(),
      weekIndex: Math.floor((startDayOfWeek + index) / 7),
    };
  });
}

const todayDay = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate(),
  ).padStart(2, "0")}`;
};

export interface TokenTooltipProvider {
  providerId: string;
  name: string;
  tokens: number;
}

export interface TokenTooltipDetails {
  date: string;
  providers: TokenTooltipProvider[];
}

export const tokenProviderTodayTotals = (
  models: ModelTokenActivity[] = [],
  providerOrder: string[] = TOKEN_SUMMARY_PROVIDER_ORDER,
  isProviderDisplaying?: (providerId: string) => boolean,
): TokenTooltipProvider[] => {
  const allowedOrder = providerOrder.filter(
    (providerId) =>
      TOKEN_SUMMARY_PROVIDER_ORDER.includes(providerId) &&
      (providerId !== "qoder" || models.some((model) => model?.providerId === "qoder")) &&
      (!isProviderDisplaying || isProviderDisplaying(providerId)),
  );
  const providers = new Map<string, TokenTooltipProvider>(
    allowedOrder.map((providerId) => [
      providerId,
      {
        providerId,
        name: PROVIDER_NAMES[providerId] ?? providerId,
        tokens: 0,
      },
    ]),
  );
  for (const model of models ?? []) {
    if (!model || !allowedOrder.includes(model.providerId)) continue;
    const tokens = Number.isFinite(model.today?.totalTokens)
      ? Math.max(0, model.today.totalTokens)
      : 0;
    const provider = providers.get(model.providerId) ?? {
      providerId: model.providerId,
      name: PROVIDER_NAMES[model.providerId] ?? model.providerId,
      tokens: 0,
    };
    provider.tokens += tokens;
    providers.set(model.providerId, provider);
  }
  return allowedOrder
    .map((providerId) => providers.get(providerId))
    .filter((p): p is TokenTooltipProvider => p != null);
};

export const tokenTooltipDetails = (
  cell: TokenHeatmapCell,
  models: ModelTokenActivity[] = [],
  providerOrder: string[] = PROVIDER_ORDER,
): TokenTooltipDetails => {
  const [, month, day] = cell.day.split("-").map(Number);
  const providers = new Map<
    string,
    {
      providerId: string;
      name: string;
      tokens: number;
    }
  >();
  for (const model of models ?? []) {
    if (!model) continue;
    const tokens = model.history?.find((usage) => usage.day === cell.day)?.totalTokens ?? 0;
    if (!Number.isFinite(tokens) || tokens <= 0 || !PROVIDER_ORDER.includes(model.providerId)) {
      continue;
    }
    const provider = providers.get(model.providerId) ?? {
      providerId: model.providerId,
      name: PROVIDER_NAMES[model.providerId] ?? model.providerId,
      tokens: 0,
    };
    provider.tokens += tokens;
    providers.set(model.providerId, provider);
  }
  const providerDetails = Array.from(providers.values()).sort((left, right) => {
    const leftOrder = providerOrder.indexOf(left.providerId);
    const rightOrder = providerOrder.indexOf(right.providerId);
    return (
      (leftOrder < 0 ? providerOrder.length : leftOrder) -
        (rightOrder < 0 ? providerOrder.length : rightOrder) ||
      left.providerId.localeCompare(right.providerId)
    );
  });
  return {
    date: `${month}月${day}日`,
    providers: providerDetails,
  };
};

export function TokenTooltipContent({
  details,
  appearance = "dark",
  baseColor,
}: {
  details: TokenTooltipDetails;
  appearance?: "light" | "dark";
  baseColor?: string | null;
}) {
  const maximum = Math.max(0, ...details.providers.map((provider) => provider.tokens));

  return (
    <div className="tray-token-tooltip-content">
      <div className="tray-token-tooltip-date">{details.date}</div>
      {details.providers.length > 0 ? (
        <div className="tray-token-tooltip-list">
          {details.providers.map((provider) => {
            const tokenCount = formatTokenCountParts(provider.tokens);
            const level = tokenHeatLevel(provider.tokens, maximum);
            const style = {
              "--tray-token-tooltip-value": tokenTooltipColor(
                provider.tokens,
                maximum,
                appearance,
                baseColor,
              ),
            } as CSSProperties;
            return (
              <div
                className="tray-token-tooltip-row"
                data-provider={provider.providerId}
                data-token-level={level}
                key={provider.providerId}
                style={style}
              >
                <span className="tray-token-tooltip-model">{provider.name}</span>
                <span className="tray-token-tooltip-value">{tokenCount.value}</span>
                <span className="tray-token-tooltip-unit">{tokenCount.unit}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="tray-token-tooltip-empty">暂无明细</p>
      )}
    </div>
  );
}

function TokenActivityTooltip({
  children,
  details,
  appearance,
  baseColor,
}: {
  children: ReactElement;
  details: TokenTooltipDetails;
  appearance: "light" | "dark";
  baseColor?: string | null;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const arrowRef = useRef<SVGSVGElement | null>(null);
  const { context, refs, floatingStyles } = useFloating({
    open: isOpen,
    onOpenChange: setIsOpen,
    placement: "top",
    middleware: [flip(), offset(7), shift({ padding: 8 }), arrow({ element: arrowRef })],
    whileElementsMounted: autoUpdate,
  });
  const hover = useHover(context, { restMs: 100 });
  const dismiss = useDismiss(context);
  const role = useRole(context, { role: "tooltip" });
  const { getReferenceProps, getFloatingProps } = useInteractions([hover, dismiss, role]);
  const { isMounted, styles: transitionStyles } = useTransitionStyles(context, {
    duration: 80,
  });
  const reference = children as ReactElement<{ ref: Ref<unknown> }>;

  return (
    <>
      {cloneElement(reference, { ref: refs.setReference, ...getReferenceProps() })}
      {isMounted && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            className="tray-token-tooltip"
            style={{ ...floatingStyles, ...transitionStyles }}
            {...getFloatingProps()}
          >
            <TokenTooltipContent details={details} appearance={appearance} baseColor={baseColor} />
            <FloatingArrow ref={arrowRef} context={context} className="tray-token-tooltip-arrow" />
          </div>
        </FloatingPortal>
      )}
    </>
  );
}

/**
 * The accessible text form mirrors the structured visual tooltip without
 * exposing internal model identifiers or adding a second daily total.
 */
export const formatTokenTooltip = (
  cell: TokenHeatmapCell,
  models: ModelTokenActivity[] = [],
  providerOrder: string[] = PROVIDER_ORDER,
) => {
  const details = tokenTooltipDetails(cell, models, providerOrder);
  const lines = [details.date];
  if (details.providers.length === 0) {
    lines.push("暂无明细");
    return lines.join("\n");
  }
  lines.push(
    ...details.providers.map(
      (provider) => `${provider.name}  ${formatTokenCount(provider.tokens)}`,
    ),
  );
  return lines.join("\n");
};

function modelHistory(models: ModelTokenActivity[]): TokenUsageHistoryDay[] {
  const days = new Map<string, TokenUsageHistoryDay>();
  for (const model of models) {
    for (const usage of model.history ?? []) {
      const previous = days.get(usage.day);
      days.set(
        usage.day,
        previous
          ? {
              day: usage.day,
              totalTokens: previous.totalTokens + usage.totalTokens,
              inputTokens: previous.inputTokens + usage.inputTokens,
              cachedInputTokens: previous.cachedInputTokens + usage.cachedInputTokens,
              nonCachedInputTokens: previous.nonCachedInputTokens + usage.nonCachedInputTokens,
              sessionCount: previous.sessionCount + usage.sessionCount,
              callCount: previous.callCount + usage.callCount,
            }
          : usage,
      );
    }
  }
  return [...days.values()];
}

export function TokenActivityCard({
  activity,
  sectionRef,
  appearance = "dark",
  baseColor,
  providerOrder = PROVIDER_ORDER,
  isProviderDisplaying,
}: {
  activity: TokenActivity;
  sectionRef?: Ref<HTMLElement>;
  appearance?: "light" | "dark";
  baseColor?: string | null;
  providerOrder?: string[];
  isProviderDisplaying?: (providerId: string) => boolean;
}) {
  const currentDay = todayDay();
  const detailModels = (activity?.models ?? []).filter(
    (model) => !isProviderDisplaying || isProviderDisplaying(model.providerId),
  );
  const history = isProviderDisplaying ? modelHistory(detailModels) : (activity?.history ?? []);
  const totalToday = isProviderDisplaying
    ? detailModels.reduce((total, model) => total + (model.today?.totalTokens ?? 0), 0)
    : (activity?.today?.totalTokens ?? 0);
  const cells = buildTokenHeatmap(history, currentDay);
  const maximum = Math.max(0, ...cells.map((cell) => cell.totalTokens));
  const activeDays = cells.filter((cell) => cell.totalTokens > 0);
  const rangeSummary = activeDays.length
    ? `最近90天有 ${activeDays.length} 天记录 Token 活动，最高单日 ${formatTokenCount(maximum)}。`
    : "最近90天暂无 Token 活动记录。";
  const cellsByDay = new Map(cells.map((cell) => [cell.day, cell]));
  const calendarData = cells.map((cell) => ({
    date: cell.day,
    count: cell.totalTokens,
    level: tokenHeatLevel(cell.totalTokens, maximum),
  }));
  const providerTotals = tokenProviderTodayTotals(
    detailModels,
    providerOrder,
    isProviderDisplaying,
  );
  return (
    <section
      ref={sectionRef}
      className="tray-token-section"
      aria-label="Token 使用统计"
      style={
        baseColor
          ? ({
              "--tray-token-accent": tokenTooltipColor(1, 1, appearance, baseColor),
            } as CSSProperties)
          : undefined
      }
    >
      <div className="tray-token-heatmap">
        <div className="tray-token-provider-summary">
          <dl className="tray-token-metrics">
            <div className="tray-token-metric tray-token-metric--primary">
              <dt className="tray-token-metric-label">今日 Token 来源</dt>
              <dd>{formatTokenCount(totalToday)}</dd>
            </div>
          </dl>
          {providerTotals.length > 0 && (
            <dl className="tray-token-provider-totals" aria-label="今日 Token 来源">
              {providerTotals.map((provider) => (
                <div className="tray-token-provider-total" key={provider.providerId}>
                  <dt>{provider.name}</dt>
                  <dd>{formatTokenCount(provider.tokens)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        <div className="tray-token-calendar-graphic" role="img" aria-label={rangeSummary}>
          <ActivityCalendar
            className="tray-token-calendar"
            colorScheme={appearance}
            data={calendarData}
            blockMargin={TOKEN_HEATMAP_BLOCK_MARGIN}
            blockRadius={3}
            blockSize={TOKEN_HEATMAP_BLOCK_SIZE}
            fontSize={10}
            labels={{
              months: [...TOKEN_MONTH_LABELS],
              weekdays: ["日", "一", "二", "三", "四", "五", "六"],
            }}
            maxLevel={4}
            minLevel={0}
            showColorLegend={false}
            showTotalCount={false}
            showWeekdayLabels={false}
            theme={{
              dark: baseColor ? tokenPalette(baseColor, "dark") : [...TOKEN_HEATMAP_COLORS_DARK],
              light: baseColor ? tokenPalette(baseColor, "light") : [...TOKEN_HEATMAP_COLORS_LIGHT],
            }}
            renderBlock={(block, activityDay) => {
              const cell = cellsByDay.get(activityDay.date);
              return cell ? (
                <TokenActivityTooltip
                  details={tokenTooltipDetails(cell, detailModels, providerOrder)}
                  appearance={appearance}
                  baseColor={baseColor}
                >
                  {block}
                </TokenActivityTooltip>
              ) : (
                block
              );
            }}
            weekStart={0}
          />
        </div>
      </div>
      <ul className="tray-token-accessible-details" aria-label="每日 Token 明细">
        {activeDays.map((cell) => (
          <li key={cell.day}>{formatTokenTooltip(cell, detailModels, providerOrder)}</li>
        ))}
      </ul>
    </section>
  );
}
