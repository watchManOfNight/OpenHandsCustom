import { request } from "node:http";

export function dockerRequest(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      {
        socketPath: "/var/run/docker.sock",
        path,
        method,
        headers: payload
          ? {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const error = new Error(
              `Docker ${method} request failed (${res.statusCode})`,
            );
            error.statusCode = res.statusCode;
            reject(error);
            return;
          }
          const text = Buffer.concat(chunks).toString();
          try {
            resolve(text ? JSON.parse(text) : null);
          } catch {
            reject(new Error("Invalid Docker response"));
          }
        });
      },
    );
    req.setTimeout(30000, () =>
      req.destroy(new Error("Docker request timed out")),
    );
    req.on("error", reject);
    req.end(payload);
  });
}
