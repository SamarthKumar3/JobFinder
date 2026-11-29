const deadline = Date.now() + 30000;
let lastError = "Dashboard did not start";
while (Date.now() < deadline) {
  try {
    const response = await fetch("http://127.0.0.1:4100/api/health", {
      signal: AbortSignal.timeout(2000),
    });
    if (response.ok && (await response.json()).ok) {
      console.log("Dashboard ready: http://127.0.0.1:4100");
      process.exit(0);
    }
    lastError = `Health check returned HTTP ${response.status}`;
  } catch (error) {
    lastError = error.message;
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
console.error(`${lastError}. Check data/logs/server.log.`);
process.exitCode = 1;
