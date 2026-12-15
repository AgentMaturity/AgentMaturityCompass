# Receive traces through a private HTTPS proxy

For one machine, use [the local setup](OBSERVABILITY_ONBOARDING.md). Studio normally takes telemetry only from a direct local connection. A remote application needs a network administrator to set up a private HTTPS route. Only the single-workspace Studio API supports remote ingestion. The host router continues to require a direct local client for OTLP.

## What to expose

Use a dedicated, access-controlled reverse proxy on the Studio host. Publish only HTTPS `POST /v1/traces` to approved senders. Keep the API, gateway and dashboards private. Require callers to validate the certificate. Keep request bodies and credentials out of proxy logs. Apply connection and size limits at ingress.

The proxy **must replace all incoming forwarding headers**. It must write the actual client IP in `X-Forwarded-For` and set `X-Forwarded-Proto` to the single value `https` only after terminating TLS. Omit `Forwarded` and `X-Real-IP`. A supplied `X-Real-IP` must agree with the client address. Pass the exporter's `x-amc-lease`, content type and encoding. Do not add a shared lease to traffic at the proxy.

If multiple proxies are essential, authenticate and encrypt the links between machines. The first proxy replaces the incoming headers. Each later proxy appends its immediate peer to the address list and preserves the verified protocol. List each trusted proxy using its individual IPv4 `/32` address or IPv6 loopback. Studio checks the exact number of entries. It relies on the last trusted proxy to report the original TLS connection accurately. Studio cannot detect a proxy that silently strips every sign of forwarding and connects from an address configured as a local client.

## Configure an isolated workspace

For this example the proxy connects over IPv4 loopback. Replace `10.42.3.17/32` with the allowed sender's actual private address. Use the workspace owner's normal startup environment.

```sh
AMC_OTLP_REMOTE_TRACES=1 \
AMC_ALLOWED_CIDRS=10.42.3.17/32 \
AMC_TRUSTED_PROXY_HOPS=1 \
AMC_TRUSTED_PROXY_CIDRS=127.0.0.1/32 \
amc studio start --bind 127.0.0.1
```

The switch is read at startup. It opens no port on its own. The existing `--bind` setting selects the listener. Prefer the same-host setup above. A separate network proxy requires a private, protected link to Studio and a firewall that restricts access to that listener. The Studio HTTP listener does not terminate TLS. Every OTLP export arriving from the named proxy requires forwarding metadata, including local tools using its address. Use a separate receiver if the local workflow needs that address.

In the same workspace issue a short credential for a fictional check. Choose a new owner-only file outside the repository.

```sh
amc observe otel-setup lease-file --project support --agent intake \
  --synthetic --out "$HOME/support-probe.lease"
```

Inject its trimmed contents as `x-amc-lease` through your exporter's secret manager. Use the HTTPS trace endpoint and `http/protobuf` or `http/json`. Never put the credential in a URL. A regular connection lease cannot authorize remote export. The credential must cover only `hook:observe`, the trace route and one [signed project enrollment](TRACE_PROJECTIONS.md). It expires within ten minutes. Issue a new one for a subsequent test. Keep the same region code as the receiver when region routing is enabled.

## Check the result

1. With the switch unset, restart Studio and confirm that the proxy receives HTTP 403. Check that a forwarding header from an untrusted peer also fails.
2. Enable the switch and restart. A correctly forwarded request without a valid credential should get 401. An invalid project enrollment, a wrong region or excess privileges can also cause 403. Logs and metrics stay local.
3. Send one fictional example with a dedicated credential. Expect 200, then [verify the receipt](OBSERVABILITY_ONBOARDING.md) using the agent, project, trace and span IDs, the start time and a monitor fingerprint obtained separately. A retry of the same span should leave one record.
4. To close the route, remove it at the proxy, revoke the lease and restart Studio with the switch unset. Verify the refusal again.

The [same size, rate and encoding limits](OBSERVABILITY.md#receiving-opentelemetry-from-agent-runtimes-otlphttp) apply. The signed receipt preserves the minimized project record. The application supplied the claim. The receipt cannot establish that the reported action happened or was safe.

See the [OpenTelemetry security guidance](https://opentelemetry.io/docs/security/config-best-practices/) for protecting the collector and its communications.
