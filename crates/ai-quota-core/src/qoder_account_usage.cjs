// Run with the Node runtime bundled in the installed Qoder desktop app.
const { writeSync } = require("node:fs");
const [archive, cli] = process.argv.slice(1);
delete process.env.ELECTRON_RUN_AS_NODE;

const abortController = new AbortController();
setTimeout(() => abortController.abort(), 10_000);
setTimeout(() => process.exit(1), 12_000);

async function readUsage() {
  const sdk = `${archive}/node_modules/@qoder-ai/qoder-agent-sdk/dist/index.js`;
  const { query, qodercliAuth } = require(sdk);
  let release;
  const idle = new Promise((resolve) => {
    release = resolve;
  });
  async function* noPrompt() {
    await idle;
  }

  const q = query({
    prompt: noPrompt(),
    options: {
      auth: qodercliAuth(),
      pathToQoderCLIExecutable: cli,
      cwd: process.cwd(),
      settingSources: [],
      abortController,
    },
  });
  try {
    await q.initializationResult();
    const usage = await q.getUsageInfo();
    const bucket = (data, total) => data && ({ used: data.used, total: data[total] });
    return usage && {
      expiresAt: usage.expiresAt,
      pools: [
        bucket(usage.userQuota, "total"),
        bucket(usage.addOnQuota, "total"),
        bucket(usage.orgResourcePackage, "cap"),
      ],
    };
  } finally {
    release();
    await q.close();
  }
}

readUsage()
  .then((account) => writeSync(1, JSON.stringify(account ?? null)))
  .then(() => process.exit(0), () => process.exit(1));
