// A second process with its own HTTP connection that communicates only over HTTP.
let input = "";
for await (const chunk of process.stdin) input += chunk;
const { url, headers, body } = JSON.parse(input);
const response = await fetch(url, {
  method: "POST",
  headers,
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(30_000),
});
process.stdout.write(
  JSON.stringify({
    status: response.status,
    value: await response.json(),
  })
);
