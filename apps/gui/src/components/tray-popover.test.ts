import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { demoDashboard, demoSettings } from "../data/demo-data";
import type { DashboardData, ProviderId, ProviderQuota } from "../types";
import {
  TrayPopover,
  TRAY_INITIAL_HEIGHT,
  calculateTrayHeight,
  formatQuotaPoolName,
  formatQuotaPercent,
  formatRefreshDuration,
  formatResetCountdown,
  groupAntigravityQuotaPools,
  hasVisibleCodexQuota,
  hasVisibleLocalQuota,
  shouldRenderQuotaProvider,
  observeTrayContentResize,
} from "./tray-popover";

describe("tray quota overview", () => {
  it("formats reset countdowns in days and hours after one day", () => {
    expect(formatResetCountdown(362_580, 0)).toBe("4天4小时");
    expect(formatResetCountdown(86_400, 0)).toBe("1天");
    expect(formatResetCountdown(3_660, 0)).toBe("1小时1分");
    expect(formatResetCountdown(60, 0)).toBe("1分");
    expect(formatResetCountdown(0, 0)).toBe("待更新");
  });

  it("formats local provider quota values", () => {
    expect(formatQuotaPercent(98.36)).toBe("98.4%");
    expect(formatQuotaPercent(100)).toBe("100%");
    expect(formatQuotaPercent(null)).toBe("--");
    expect(formatRefreshDuration(604_620)).toBe("6天23小时");
    expect(formatRefreshDuration(90_000)).toBe("1天1小时");
    expect(formatRefreshDuration(null)).toBeNull();
    expect(formatQuotaPoolName("qoder-cn", "Plan Credits")).toBe("套餐额度");
    expect(formatQuotaPoolName("antigravity", "GEMINI MODELS")).toBe("Gemini 模型");
    expect(formatQuotaPoolName("antigravity", "GEMINI MODELS · Five Hour Limit Remaining")).toBe(
      "Gemini · 5小时",
    );
  });

  it("groups Antigravity windows without dropping unknown window names", () => {
    const groups = groupAntigravityQuotaPools([
      {
        name: "GEMINI MODELS · Weekly Limit Remaining",
        models: ["Gemini Pro"],
        used: null,
        total: null,
        remainingPercent: 98,
        refreshAfterSeconds: null,
        refreshRaw: null,
      },
      {
        name: "GEMINI MODELS · Daily Limit Remaining",
        models: ["Gemini Pro"],
        used: null,
        total: null,
        remainingPercent: 87,
        refreshAfterSeconds: null,
        refreshRaw: null,
      },
      {
        name: "GEMINI MODELS · Five Hour Limit Remaining",
        models: ["Gemini Pro"],
        used: null,
        total: null,
        remainingPercent: 91,
        refreshAfterSeconds: null,
        refreshRaw: null,
      },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.label).toBe("AGY · Google");
    expect(groups[0]?.pools.map((pool) => pool.windowLabel)).toEqual([
      "5小时",
      "每周",
      "Daily Limit Remaining",
    ]);
    expect(groups[0]?.pools[2]?.windowKind).toBe("unknown");
  });

  it("only marks real finite quota sources as visible", () => {
    expect(hasVisibleCodexQuota({ windowMinutes: null, usedPercent: 0, resetAt: null })).toBe(true);
    expect(hasVisibleCodexQuota(undefined)).toBe(false);
    expect(
      hasVisibleCodexQuota({ windowMinutes: null, usedPercent: Number.NaN, resetAt: null }),
    ).toBe(false);

    const quota = {
      id: "qoder-cn" as const,
      displayName: "Qoder 国内版",
      status: "available" as const,
      plan: null,
      expiresAtRaw: null,
      expiresAtEpoch: null,
      pools: [
        {
          name: "Plan Credits",
          models: [],
          used: null,
          total: null,
          remainingPercent: 0,
          refreshAfterSeconds: null,
          refreshRaw: null,
        },
      ],
      message: null,
    };
    expect(hasVisibleLocalQuota(quota, true, false)).toBe(true);
    expect(
      hasVisibleLocalQuota(
        { ...quota, id: "antigravity", displayName: "Antigravity" },
        true,
        false,
      ),
    ).toBe(true);
    expect(hasVisibleLocalQuota(quota, false, false)).toBe(false);
    expect(hasVisibleLocalQuota(quota, true, true)).toBe(false);
    expect(
      hasVisibleLocalQuota({ ...quota, status: "error", pools: quota.pools }, true, false),
    ).toBe(false);
    expect(
      hasVisibleLocalQuota(
        { ...quota, pools: [{ ...quota.pools[0], remainingPercent: null }] },
        true,
        false,
      ),
    ).toBe(false);
    expect(
      shouldRenderQuotaProvider({
        providerId: "zcode",
        quotaWindow: undefined,
        providerQuota: { ...quota, id: "zcode", displayName: "ZCode" },
        enabled: true,
        loading: false,
      }),
    ).toBe(true);
  });

  it("calculates the tray height from natural provider and Token sections", () => {
    expect(TRAY_INITIAL_HEIGHT).toBe(500);
    expect(calculateTrayHeight({ providerStackHeight: 0, tokenSectionHeight: 180 })).toBe(206);
    expect(calculateTrayHeight({ providerStackHeight: 64, tokenSectionHeight: 180 })).toBe(287);
  });

  it("remeasures when either tray content region changes size", () => {
    const observed: Element[] = [];
    let resizeCallback: (() => void) | undefined;
    let disconnected = false;
    class TestResizeObserver {
      constructor(callback: () => void) {
        resizeCallback = callback;
      }
      observe(element: Element) {
        observed.push(element);
      }
      disconnect() {
        disconnected = true;
      }
    }
    const providerStack = {} as Element;
    const tokenSection = {} as Element;
    let measurements = 0;

    const cleanup = observeTrayContentResize(
      [providerStack, tokenSection],
      () => {
        measurements += 1;
      },
      TestResizeObserver,
    );

    expect(observed).toEqual([providerStack, tokenSection]);
    expect(measurements).toBe(1);
    resizeCallback?.();
    expect(measurements).toBe(2);
    cleanup();
    expect(disconnected).toBe(true);
  });

  it("aligns Codex low-quota status with the rounded visible percentage", () => {
    const renderRemainingPercent = (remainingPercent: number) =>
      renderToStaticMarkup(
        createElement(TrayPopover, {
          data: {
            ...demoDashboard,
            snapshot: {
              ...demoDashboard.snapshot,
              windows: [
                {
                  ...demoDashboard.snapshot.windows[0],
                  usedPercent: 100 - remainingPercent,
                },
              ],
            },
          },
          settings: demoSettings,
          providers: [],
        }),
      );

    const warningMarkup = renderRemainingPercent(20.4);
    expect(warningMarkup).toContain(">20%</b>");
    expect(warningMarkup).toContain("tray-quota-status--warning");

    const dangerMarkup = renderRemainingPercent(10.4);
    expect(dangerMarkup).toContain(">10%</b>");
    expect(dangerMarkup).toContain("tray-quota-status--danger");

    expect(renderRemainingPercent(20.6)).not.toContain("tray-quota-status--warning");
    expect(renderRemainingPercent(10.6)).toContain("tray-quota-status--warning");
  });

  it("shows the fixed five-tool catalog without a selector or Codex trend chart", () => {
    const now = Math.floor(Date.now() / 1_000);
    const markup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: {
          ...demoDashboard,
          snapshot: {
            ...demoDashboard.snapshot,
            windows: [
              {
                ...demoDashboard.snapshot.windows[0],
                usedPercent: 68,
                resetAt: now + 134 * 3_600 + 39 * 60,
              },
            ],
          },
          resetCreditsAvailable: 1,
          resetCreditExpiresAt: new Date(2026, 7, 13, 12).getTime() / 1_000,
        },
        settings: demoSettings,
        providers: [
          {
            id: "codex",
            displayName: "Codex",
            commandName: "codex",
            executablePath: "/usr/local/bin/codex",
            version: "codex-cli 1.0.0",
            status: "available",
            quotaCollectionSupported: true,
            supportNote: "已接入额度",
          },
          {
            id: "zcode",
            displayName: "ZCode",
            commandName: "zcode",
            executablePath: "/usr/local/bin/zcode",
            version: "0.16.1",
            status: "available",
            quotaCollectionSupported: true,
            supportNote: "已接入账户周期额度",
          },
          {
            id: "claude",
            displayName: "Claude CLI",
            commandName: "claude",
            executablePath: "/opt/homebrew/bin/claude",
            version: "2.1.220",
            status: "available",
            quotaCollectionSupported: false,
            supportNote: "本地 Token 明细已接入",
          },
          {
            id: "qoder-cn",
            displayName: "Qoder 国内版",
            commandName: "qoder",
            executablePath: "/usr/local/bin/qoder",
            version: "1.1.17",
            status: "available",
            quotaCollectionSupported: true,
            supportNote: "额度接口尚未验证",
          },
          {
            id: "antigravity",
            displayName: "Antigravity",
            commandName: "agy",
            executablePath: "/usr/local/bin/agy",
            version: "1.1.11",
            status: "available",
            quotaCollectionSupported: true,
            supportNote: "额度接口尚未验证",
          },
        ],
        providerQuotas: [
          {
            id: "zcode",
            displayName: "ZCode",
            status: "available",
            plan: "max",
            expiresAtRaw: null,
            expiresAtEpoch: null,
            pools: [
              {
                name: "5小时",
                models: [],
                used: 28136,
                total: 28000,
                remainingPercent: 0,
                refreshAfterSeconds: 8_160,
                refreshRaw: "1789037434778",
              },
              {
                name: "每周",
                models: [],
                used: 67403,
                total: 140000,
                remainingPercent: 52,
                refreshAfterSeconds: 64_380,
                refreshRaw: "1789093640971",
              },
            ],
            message: null,
          },
          {
            id: "qoder-cn",
            displayName: "Qoder 国内版",
            status: "available",
            plan: "Pro Trial",
            expiresAtRaw: "Aug 24, 2026 at 09:56:12 GMT+8",
            expiresAtEpoch: new Date(2026, 7, 24, 9, 56).getTime() / 1_000,
            pools: [
              {
                name: "Plan Credits",
                models: [],
                used: 1,
                total: 300,
                remainingPercent: 99.67,
                refreshAfterSeconds: null,
                refreshRaw: null,
              },
              {
                name: "Add-on Credits",
                models: [],
                used: null,
                total: null,
                remainingPercent: null,
                refreshAfterSeconds: null,
                refreshRaw: null,
              },
            ],
            message: null,
          },
          {
            id: "antigravity",
            displayName: "Antigravity",
            status: "available",
            plan: null,
            expiresAtRaw: null,
            expiresAtEpoch: null,
            pools: [
              {
                name: "GEMINI MODELS · Weekly Limit Remaining",
                models: ["Gemini Flash", "Gemini Pro"],
                used: null,
                total: null,
                remainingPercent: 98.36,
                refreshAfterSeconds: 604_620,
                refreshRaw: "98% remaining · Refreshes in 167h 57m",
              },
              {
                name: "GEMINI MODELS · Five Hour Limit Remaining",
                models: ["Gemini Flash", "Gemini Pro"],
                used: null,
                total: null,
                remainingPercent: 97.94,
                refreshAfterSeconds: 11_040,
                refreshRaw: "98% remaining · Refreshes in 3h 4m",
              },
              {
                name: "CLAUDE AND GPT MODELS · Weekly Limit Remaining",
                models: ["Claude Opus", "Claude Sonnet", "GPT-OSS"],
                used: null,
                total: null,
                remainingPercent: 100,
                refreshAfterSeconds: null,
                refreshRaw: null,
              },
              {
                name: "CLAUDE AND GPT MODELS · Five Hour Limit Remaining",
                models: ["Claude Opus", "Claude Sonnet", "GPT-OSS"],
                used: null,
                total: null,
                remainingPercent: 100,
                refreshAfterSeconds: null,
                refreshRaw: "Quota available",
              },
            ],
            message: null,
          },
        ],
      }),
    );

    expect(markup).toContain('<dt class="tray-token-metric-label">今日 Token 来源</dt>');
    expect(markup).toContain('aria-label="Codex 额度"');
    expect(markup).toContain('aria-label="ZCode 额度"');
    expect(markup).toContain('aria-label="ZCode 5小时 额度"');
    expect(markup).toContain('aria-label="ZCode 每周 额度"');
    expect(markup).toContain('aria-label="Qoder 国内版 额度"');
    expect(markup).toContain('aria-label="AGY · Google 额度"');
    expect(markup).toContain('aria-label="AGY · Google 每周 额度"');
    expect(markup).toContain('aria-label="AGY · Google 5小时 额度"');
    expect(markup).toContain('aria-label="AGY · Claude 额度"');
    expect(markup).toContain('aria-label="AGY · Claude 每周 额度"');
    expect(markup).toContain('aria-label="AGY · Claude 5小时 额度"');
    expect(markup).toContain('data-provider="codex"');
    expect(markup).toContain('data-provider="zcode"');
    expect(markup).toContain('data-provider="qoder-cn"');
    expect(markup).toContain('data-group="gemini"');
    expect(markup).toContain('data-group="claude"');
    expect(markup.match(/tray-quota-row/g)).toHaveLength(2);
    expect(markup.match(/tray-quota-group/g)).toHaveLength(6);
    expect(markup.match(/tray-quota-window-row /g)).toHaveLength(6);
    expect(markup.match(/tray-quota-meter(?:\s|")/g)).toHaveLength(8);
    expect(markup.match(/tray-quota-meter--window/g)).toHaveLength(6);
    expect(markup).not.toContain("tray-quota-window-main");
    expect(
      markup.match(
        /tray-quota-window-row[^>]*>[\s\S]*?tray-quota-window-identity[\s\S]*?tray-quota-meter tray-quota-meter--window/g,
      ),
    ).toHaveLength(6);
    expect(markup).toMatch(/tray-quota-meter[\s\S]*?tray-quota-track[\s\S]*?tray-quota-percent/);
    expect(markup).toMatch(
      /tray-quota-window-row tray-quota-window-row--weekly[\s\S]*?tray-quota-window-identity[\s\S]*?tray-quota-window-label[\s\S]*?tray-quota-duration[\s\S]*?tray-quota-meter tray-quota-meter--window[\s\S]*?tray-quota-track tray-quota-track--window[\s\S]*?tray-quota-percent/,
    );
    expect(markup).toContain("Codex");
    expect(markup).not.toContain('aria-label="Claude CLI 额度"');
    expect(markup).toContain("Qoder 国内版");
    expect(markup).not.toContain('aria-label="Antigravity 额度"');
    expect(markup).not.toContain(">剩余额度<");
    expect(markup).not.toContain("额度暂不可用");
    expect(markup).not.toContain("本地 Token 明细已接入");
    expect(markup).not.toContain("codex-cli 1.0.0");
    expect(markup).not.toContain("1.1.17");
    expect(markup).not.toContain("1.1.11");
    expect(markup).toContain("5天14小时");
    expect(markup).not.toContain("1次重置卡");
    expect(markup).not.toContain("8月13日到期");
    expect(markup).not.toContain("加购额度");
    expect(markup).not.toContain(">暂无<");
    expect(markup).toContain("1 / 300 · Pro Trial");
    expect(markup).toContain("2.81万 / 2.8万");
    expect(markup).toContain("6.74万 / 14万");
    expect(markup).toContain("0%");
    expect(markup).toContain("52%");
    expect(markup).toMatch(
      /tray-quota-identity[\s\S]*?<strong>Codex<\/strong>[\s\S]*?tray-quota-duration/,
    );
    expect(markup).toMatch(
      /tray-quota-identity[\s\S]*?<strong>Qoder 国内版<\/strong>[\s\S]*?tray-quota-meta[\s\S]*?1 \/ 300 · Pro Trial/,
    );
    expect(markup).toContain("99.7%");
    expect(markup).toContain("98.4%");
    expect(markup).toContain("6天23小时");
    expect(markup).toContain(">每周<");
    expect(markup).toContain(">5小时<");
    expect(markup).toContain("tray-quota-window-row--weekly");
    expect(markup).toContain("tray-quota-window-row--five-hour");
    expect(markup.indexOf("ZCode 5小时 额度")).toBeLessThan(markup.indexOf("ZCode 每周 额度"));
    expect(markup.indexOf("AGY · Google 5小时 额度")).toBeLessThan(
      markup.indexOf("AGY · Google 每周 额度"),
    );
    expect(markup.indexOf("AGY · Claude 5小时 额度")).toBeLessThan(
      markup.indexOf("AGY · Claude 每周 额度"),
    );
    expect(markup).toContain("react-activity-calendar");
    expect(markup).not.toContain("tray-quota-track--muted");
    expect(markup).not.toContain("tray-provider-state");
    expect(markup).not.toContain("tray-card");
    expect(markup).not.toContain("tray-token-card");
    expect(markup).not.toContain("<select");
    expect(markup).not.toContain("tray-chart-card");
    expect(markup.indexOf("Codex")).toBeLessThan(markup.indexOf("ZCode"));
    expect(markup.indexOf("ZCode")).toBeLessThan(markup.indexOf("Qoder 国内版"));
    expect(markup.indexOf("Qoder 国内版")).toBeLessThan(markup.indexOf("AGY · Google"));
  });

  it("omits disabled and unavailable providers instead of rendering placeholders", () => {
    const markup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: demoDashboard,
        settings: {
          ...demoSettings,
          enabledProviderIds: ["codex", "zcode", "antigravity"],
        },
        providers: [],
      }),
    );

    expect(markup).toContain('aria-label="Codex 额度"');
    expect(markup).not.toContain('aria-label="ZCode 额度"');
    expect(markup).not.toContain('aria-label="Qoder 国内版 额度"');
    expect(markup).not.toContain('aria-label="Gemini 模型 额度"');
    expect(markup).not.toContain("工具未启用");
  });

  it("renders a zero-percent local pool because zero is a real quota value", () => {
    const markup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: demoDashboard,
        settings: demoSettings,
        providers: [],
        providerQuotas: [
          {
            id: "antigravity",
            displayName: "Antigravity",
            status: "available",
            plan: null,
            expiresAtRaw: null,
            expiresAtEpoch: null,
            pools: [
              {
                name: "CLAUDE AND GPT MODELS",
                models: [],
                used: null,
                total: null,
                remainingPercent: 0,
                refreshAfterSeconds: null,
                refreshRaw: null,
              },
            ],
            message: null,
          },
        ],
      }),
    );
    expect(markup).toContain('aria-label="AGY · Claude 未知窗口 额度"');
    expect(markup).toContain(">0%<");
  });

  it("marks provider quotas as stale once their last fetch is too old", () => {
    const nowSeconds = Math.floor(Date.now() / 1_000);
    const zcodeQuota = (fetchedAtEpoch?: number) => ({
      id: "zcode" as const,
      displayName: "ZCode",
      status: "available" as const,
      fetchedAtEpoch,
      plan: null,
      expiresAtRaw: null,
      expiresAtEpoch: null,
      pools: [
        {
          name: "每周",
          models: [],
          used: 6451,
          total: 140000,
          remainingPercent: 96,
          refreshAfterSeconds: 3600,
          refreshRaw: null,
        },
      ],
      message: null,
    });

    const staleMarkup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: demoDashboard,
        settings: demoSettings,
        providers: [],
        providerQuotas: [{ ...zcodeQuota(nowSeconds - 20 * 60), message: "本地 CLI 版本探测失败" }],
      }),
    );
    expect(staleMarkup).toContain("数据过期");
    expect(staleMarkup).toContain("最近一次拉取失败");

    const freshMarkup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: demoDashboard,
        settings: demoSettings,
        providers: [],
        providerQuotas: [zcodeQuota(nowSeconds - 60)],
      }),
    );
    expect(freshMarkup).not.toContain("数据过期");

    const legacyMarkup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: demoDashboard,
        settings: demoSettings,
        providers: [],
        providerQuotas: [zcodeQuota()],
      }),
    );
    expect(legacyMarkup).not.toContain("数据过期");
  });

  it("renders quota reset countdowns without collection timestamps", () => {
    const markup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: demoDashboard,
        settings: demoSettings,
        providers: [],
        providerQuotas: [],
      }),
    );
    expect(markup).toContain("后重置");
    expect(markup).not.toContain("前更新");
    expect(markup).not.toContain("上次写入快照");
  });

  it("hides stale local quotas while loading, in error, or without finite pools", () => {
    const disabledMarkup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: demoDashboard,
        settings: {
          ...demoSettings,
          enabledProviderIds: ["codex", "zcode", "antigravity"],
        },
        providers: [],
        providerQuotasLoading: true,
      }),
    );
    expect(disabledMarkup).not.toContain('aria-label="Qoder 国内版 额度"');

    const disabledWithStaleQuotaMarkup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: demoDashboard,
        settings: {
          ...demoSettings,
          enabledProviderIds: ["codex", "zcode", "antigravity"],
        },
        providers: [],
        providerQuotas: [
          {
            id: "qoder-cn",
            displayName: "Qoder 国内版",
            status: "available",
            plan: "Pro Trial",
            expiresAtRaw: null,
            expiresAtEpoch: null,
            pools: [
              {
                name: "Plan Credits",
                models: [],
                used: 1,
                total: 300,
                remainingPercent: 99.67,
                refreshAfterSeconds: null,
                refreshRaw: null,
              },
            ],
            message: null,
          },
        ],
      }),
    );
    expect(disabledWithStaleQuotaMarkup).not.toContain('aria-label="Qoder 国内版 额度"');
    expect(disabledWithStaleQuotaMarkup).not.toContain("套餐额度");
    expect(disabledWithStaleQuotaMarkup).not.toContain("Pro Trial");

    const unavailableMarkup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: demoDashboard,
        settings: demoSettings,
        providers: [],
        providerQuotas: [
          {
            id: "qoder-cn",
            displayName: "Qoder 国内版",
            status: "available",
            plan: "Pro Trial",
            expiresAtRaw: null,
            expiresAtEpoch: null,
            pools: [
              {
                name: "Plan Credits",
                models: [],
                used: null,
                total: null,
                remainingPercent: null,
                refreshAfterSeconds: null,
                refreshRaw: null,
              },
            ],
            message: null,
          },
        ],
      }),
    );
    expect(unavailableMarkup).not.toContain('aria-label="Qoder 国内版 额度"');
    expect(unavailableMarkup).not.toContain("额度暂不可用");
    expect(unavailableMarkup).not.toContain("Pro Trial");
  });

  it("keeps only Token activity when there are no quota sources", () => {
    const markup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: {
          ...demoDashboard,
          snapshot: { ...demoDashboard.snapshot, windows: [] },
        },
        settings: demoSettings,
        providers: [],
      }),
    );

    expect(markup).not.toContain("tray-usage-stack");
    expect(markup).not.toContain("tray-section-divider");
    expect(markup).toContain('<dt class="tray-token-metric-label">今日 Token 来源</dt>');
  });

  it("respects providerModes (collect_only, disabled) and providerOrder in popover", () => {
    const customSettings = {
      ...demoSettings,
      providerOrder: ["antigravity", "codex", "qoder-cn", "zcode", "claude"] as ProviderId[],
      providerModes: {
        "qoder-cn": "collect_only" as const,
        zcode: "disabled" as const,
      },
    };

    const markup = renderToStaticMarkup(
      createElement(TrayPopover, {
        data: demoDashboard,
        settings: customSettings,
        providers: [],
        providerQuotas: [
          {
            id: "qoder-cn",
            displayName: "Qoder 国内版",
            status: "available",
            plan: "Pro Trial",
            expiresAtRaw: null,
            expiresAtEpoch: null,
            pools: [
              {
                name: "Plan Credits",
                models: [],
                used: 1,
                total: 300,
                remainingPercent: 99.67,
                refreshAfterSeconds: null,
                refreshRaw: null,
              },
            ],
            message: null,
          },
        ],
      }),
    );

    // Qoder is collect_only -> should not show quota meter row in popover
    expect(markup).not.toContain('aria-label="Qoder 国内版 额度"');

    // ZCode is disabled -> should not show in today token sources
    expect(markup).not.toContain("<dt>ZCode</dt>");
    // Codex should still be present
    expect(markup).toContain("<dt>Codex</dt>");
  });
  it("shows one Qoder quota row only when credits exist and keeps Token usage in the heatmap", () => {
    const usage = {
      totalTokens: 7_472_000,
      inputTokens: 0,
      cachedInputTokens: 0,
      nonCachedInputTokens: 0,
      callCount: 1,
      sessionCount: 1,
    };
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const day = { ...usage, day: date };
    const data: DashboardData = {
      ...demoDashboard,
      tokenActivity: {
        today: usage,
        history: [day],
        models: [
          {
            providerId: "qoder",
            modelId: "smodel",
            displayName: "Qoder",
            today: usage,
            history: [day],
          },
        ],
        lastScannedAt: null,
      },
    };
    const render = (
      mode: "collect_and_display" | "collect_only" | "disabled",
      dashboard = data,
      providerQuotas: ProviderQuota[] = [],
    ) =>
      renderToStaticMarkup(
        createElement(TrayPopover, {
          data: dashboard,
          settings: {
            ...demoSettings,
            providerOrder: ["codex", "qoder"],
            enabledProviderIds: mode === "disabled" ? ["codex"] : ["codex", "qoder"],
            providerModes: { codex: "collect_only", qoder: mode },
          },
          providerQuotas,
          providers: [],
        }),
      );

    const shown = render("collect_and_display");
    expect(shown).not.toContain('data-provider="qoder"');
    expect(shown).not.toContain("额度暂不可用");
    expect(shown).toContain("<dt>Qoder</dt>");
    expect(shown).toContain("747.2万");
    expect(shown).not.toContain('aria-label="Codex 额度"');
    expect(shown).toContain("最近90天有 1 天记录 Token 活动");

    const quota: ProviderQuota = {
      id: "qoder",
      displayName: "Qoder",
      status: "available",
      plan: null,
      expiresAtRaw: null,
      expiresAtEpoch: new Date(2026, 11, 21, 12).getTime() / 1_000,
      pools: [
        {
          name: "Plan Credits",
          models: [],
          used: 25,
          total: 100,
          remainingPercent: 75,
          refreshAfterSeconds: null,
          refreshRaw: null,
        },
      ],
      message: null,
    };
    expect(render("collect_and_display", data, [quota])).toContain(
      ">25 / 100 Credits · 余 75% · 12月21日</span>",
    );
    const creditsOnly = {
      ...quota,
      pools: [
        {
          ...quota.pools[0],
          name: "Org Resource Package",
          used: 12_345,
          total: null,
          remainingPercent: null,
        },
      ],
    };
    const creditsMarkup = render("collect_and_display", data, [creditsOnly]);
    expect(creditsMarkup).toContain('data-provider="qoder" aria-label="Qoder 额度"');
    expect(creditsMarkup).toMatch(
      /<strong>Qoder<\/strong><span[^>]*>12,345 Credits · 12月21日<\/span>/,
    );
    expect(creditsMarkup).toContain('title="已用 12,345 Credits · 周期至 12月21日"');
    expect(creditsMarkup).not.toContain("组织资源包");
    expect(creditsMarkup).not.toContain("今日 747.2万 Token");
    expect(
      render("collect_and_display", data, [{ ...creditsOnly, expiresAtEpoch: null }]),
    ).toContain(">12,345 Credits</span>");
    expect(creditsMarkup).not.toContain('role="progressbar"');
    const completeMarkup = render("collect_and_display", data, [
      { ...quota, pools: [...quota.pools, ...creditsOnly.pools] },
    ]);
    expect(completeMarkup).toContain("25 / 100 Credits");
    expect(completeMarkup).not.toContain("已用 12,345 Credits");
    for (const mode of ["collect_only", "disabled"] as const) {
      const hidden = render(mode, data, [creditsOnly]);
      expect(hidden).not.toContain('data-provider="qoder"');
      expect(hidden).not.toContain("747.2万");
      expect(hidden).toContain("最近90天暂无 Token 活动记录");
    }
    expect(render("collect_and_display", data, [{ ...quota, id: "qoder-cn" }])).not.toContain(
      "75%",
    );
    expect(render("collect_and_display", data, [{ ...quota, status: "error" }])).not.toContain(
      "75%",
    );
  });
});
