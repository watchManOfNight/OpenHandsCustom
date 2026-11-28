export async function waitForHttp(
  url,
  {
    timeoutMs = 20000,
    intervalMs = 200,
    fetcher = fetch,
    pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetcher(url, {
        signal: AbortSignal.timeout(
          Math.max(1, Math.min(1000, deadline - Date.now())),
        ),
      });
      const ready = response.ok;
      await response.body?.cancel();
      if (ready) return;
    } catch {
      // Starting processes can refuse connections before opening their port.
    }
    await pause(intervalMs);
  }
  throw new Error(
    `Service did not become ready: ${new URL(url).origin}${new URL(url).pathname}`,
  );
}
