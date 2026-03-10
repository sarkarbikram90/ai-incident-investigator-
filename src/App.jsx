import { useState, useEffect, useRef } from "react";

// ─── Mock Data ───────────────────────────────────────────────────────────────

const MOCK_LOGS = `2026-03-10T14:23:01Z ERROR [payment-service] Connection timeout to postgres://db-primary:5432 after 30000ms
2026-03-10T14:23:02Z ERROR [payment-service] Retry attempt 1/3 failed: ECONNREFUSED
2026-03-10T14:23:03Z WARN  [api-gateway] Upstream payment-service returning 503
2026-03-10T14:23:04Z ERROR [payment-service] Retry attempt 2/3 failed: ECONNREFUSED
2026-03-10T14:23:05Z ERROR [payment-service] All retries exhausted. Circuit breaker OPEN
2026-03-10T14:23:06Z ERROR [order-service] Payment validation failed: upstream unavailable
2026-03-10T14:23:06Z WARN  [api-gateway] High error rate detected: 847 errors/min (threshold: 100)
2026-03-10T14:23:07Z ERROR [notification-service] Failed to send order confirmation: order-service timeout
2026-03-10T14:23:08Z FATAL [payment-service] OOM kill signal received. Memory: 4.1GB / 4GB limit
2026-03-10T14:23:09Z INFO  [k8s] Pod payment-service-7d9f8b-xkp2q restarting (CrashLoopBackOff)`;

const MOCK_METRICS = {
  cpu: [12, 15, 18, 14, 22, 45, 78, 92, 95, 89],
  memory: [41, 42, 43, 44, 55, 67, 79, 91, 98, 96],
  errorRate: [0.1, 0.2, 0.1, 0.3, 2.1, 8.4, 34.2, 67.8, 71.2, 69.4],
  latencyP99: [120, 118, 125, 122, 340, 890, 2100, 4500, 5200, 4900],
  labels: ["14:14", "14:15", "14:16", "14:17", "14:18", "14:19", "14:20", "14:21", "14:22", "14:23"],
};

const MOCK_DEPLOYMENTS = [
  { time: "14:15:00Z", service: "payment-service", version: "v2.4.1 → v2.4.2", author: "alice@corp.com", status: "success", changes: "Increased DB connection pool size from 10 to 50" },
  { time: "13:42:00Z", service: "api-gateway", version: "v1.8.0 → v1.8.1", author: "bob@corp.com", status: "success", changes: "Updated rate limiting thresholds" },
  { time: "11:20:00Z", service: "order-service", version: "v3.1.0 → v3.1.1", author: "carol@corp.com", status: "success", changes: "Bug fix: null pointer in checkout flow" },
];

const ALERT_PRESETS = [
  {
    name: "Payment Service Down",
    severity: "critical",
    service: "payment-service",
    alert: "ALERT: payment-service error rate 71.2% (threshold: 5%). P99 latency: 4900ms. Pod in CrashLoopBackOff.",
  },
  {
    name: "High Memory Usage",
    severity: "warning",
    service: "auth-service",
    alert: "WARN: auth-service memory usage at 94% of limit (3.8GB/4GB). OOM risk detected.",
  },
  {
    name: "Database Slow Queries",
    severity: "critical",
    service: "postgres-primary",
    alert: "ALERT: postgres-primary query latency P99 = 8200ms (threshold: 500ms). 234 queries in wait state.",
  },
];

// ─── Helpers ─────────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function cn(...classes) {
  return classes.filter(Boolean).join(" ");
}

// ─── Mini Sparkline ───────────────────────────────────────────────────────────

function Sparkline({ data, color = "#f97316", height = 40 }) {
  const max = Math.max(...data);
  const min = Math.min(...data);
  const range = max - min || 1;
  const w = 120, h = height;
  const pts = data
    .map((v, i) => {
      const x = (i / (data.length - 1)) * w;
      const y = h - ((v - min) / range) * h;
      return `${x},${y}`;
    })
    .join(" ");

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ overflow: "visible" }}>
      <defs>
        <linearGradient id={`grad-${color.replace("#","")}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.3" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon
        points={`0,${h} ${pts} ${w},${h}`}
        fill={`url(#grad-${color.replace("#","")})`}
      />
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      {/* last point dot */}
      {(() => {
        const last = data[data.length - 1];
        const x = w;
        const y = h - ((last - min) / range) * h;
        return <circle cx={x} cy={y} r="3" fill={color} />;
      })()}
    </svg>
  );
}

// ─── Agent Step Component ─────────────────────────────────────────────────────

function AgentStep({ step, index, active, done }) {
  const icons = ["🔍", "📋", "📈", "🚀", "🧠", "📝"];
  return (
    <div
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: "12px",
        padding: "12px 16px",
        borderRadius: "8px",
        background: done ? "rgba(34,197,94,0.07)" : active ? "rgba(249,115,22,0.08)" : "transparent",
        border: done ? "1px solid rgba(34,197,94,0.2)" : active ? "1px solid rgba(249,115,22,0.25)" : "1px solid transparent",
        transition: "all 0.4s ease",
        opacity: !active && !done ? 0.4 : 1,
      }}
    >
      <div
        style={{
          width: "32px",
          height: "32px",
          borderRadius: "50%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "14px",
          flexShrink: 0,
          background: done ? "rgba(34,197,94,0.15)" : active ? "rgba(249,115,22,0.15)" : "rgba(255,255,255,0.05)",
          animation: active ? "pulse 1.5s infinite" : "none",
        }}
      >
        {done ? "✓" : icons[index] || "•"}
      </div>
      <div>
        <div style={{ fontSize: "13px", fontWeight: 600, color: done ? "#4ade80" : active ? "#fb923c" : "#94a3b8", fontFamily: "'JetBrains Mono', monospace" }}>
          {step.label}
        </div>
        {(active || done) && step.detail && (
          <div style={{ fontSize: "11px", color: "#64748b", marginTop: "3px", fontFamily: "monospace" }}>
            {step.detail}
          </div>
        )}
      </div>
      {active && (
        <div style={{ marginLeft: "auto", display: "flex", gap: "3px", alignItems: "center", paddingTop: "8px" }}>
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              style={{
                width: "4px", height: "4px", borderRadius: "50%",
                background: "#f97316",
                animation: `bounce 0.8s ${i * 0.15}s infinite`,
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── RCA Output ───────────────────────────────────────────────────────────────

function RCAOutput({ rca, streaming }) {
  const endRef = useRef(null);
  useEffect(() => {
    if (streaming) endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [rca, streaming]);

  if (!rca) return null;

  return (
    <div style={{
      background: "rgba(15,23,42,0.8)",
      border: "1px solid rgba(249,115,22,0.3)",
      borderRadius: "12px",
      padding: "24px",
      marginTop: "24px",
      fontFamily: "'JetBrains Mono', monospace",
      fontSize: "13px",
      lineHeight: "1.8",
      color: "#e2e8f0",
      whiteSpace: "pre-wrap",
      maxHeight: "520px",
      overflowY: "auto",
      position: "relative",
    }}>
      <div style={{
        position: "absolute", top: "12px", right: "16px",
        fontSize: "10px", color: "#f97316", fontWeight: 700,
        letterSpacing: "0.15em",
        display: "flex", alignItems: "center", gap: "6px",
      }}>
        {streaming && <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: "#f97316", display: "inline-block", animation: "pulse 1s infinite" }} />}
        {streaming ? "ANALYZING..." : "RCA COMPLETE"}
      </div>
      <div style={{ color: "#fb923c", marginBottom: "12px", fontSize: "11px", letterSpacing: "0.1em" }}>
        ━━ ROOT CAUSE ANALYSIS REPORT ━━━━━━━━━━━━━━━━━━━━━━━━━━━━
      </div>
      {rca}
      {streaming && <span style={{ borderRight: "2px solid #f97316", animation: "blink 0.7s infinite", marginLeft: "2px" }}>&nbsp;</span>}
      <div ref={endRef} />
    </div>
  );
}

// ─── Main App ─────────────────────────────────────────────────────────────────

export default function App() {
  const [alert, setAlert] = useState(ALERT_PRESETS[0].alert);
  const [logs, setLogs] = useState(MOCK_LOGS);
  const [activePreset, setActivePreset] = useState(0);
  const [investigating, setInvestigating] = useState(false);
  const [agentSteps, setAgentSteps] = useState([]);
  const [currentStep, setCurrentStep] = useState(-1);
  const [rca, setRca] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [done, setDone] = useState(false);
  const [activeTab, setActiveTab] = useState("alert");
  const [error, setError] = useState(null);

  const steps = [
    { label: "INIT: Parsing alert context", detail: "Extracting service, severity, timestamp..." },
    { label: "FETCH: Pulling application logs", detail: `${logs.split("\n").length} log lines ingested` },
    { label: "FETCH: Scraping Prometheus metrics", detail: "CPU, memory, error rate, P99 latency" },
    { label: "FETCH: Checking deployment history", detail: `${MOCK_DEPLOYMENTS.length} recent deployments found` },
    { label: "REASON: LLM hypothesis formation", detail: "Correlating signals across data sources..." },
    { label: "GENERATE: Producing RCA summary", detail: "Writing structured incident report..." },
  ];

  async function runInvestigation() {
    setInvestigating(true);
    setAgentSteps(steps);
    setCurrentStep(-1);
    setRca("");
    setDone(false);
    setError(null);
    setActiveTab("alert");

    // Step through agent phases
    for (let i = 0; i < steps.length - 1; i++) {
      setCurrentStep(i);
      await sleep(900 + Math.random() * 600);
    }

    // Final step: call Claude API
    setCurrentStep(steps.length - 1);
    setStreaming(true);

    const systemPrompt = `You are an elite SRE (Site Reliability Engineer) AI agent conducting a root cause analysis (RCA) for a production incident. 

You have been provided with:
1. An alert that triggered the investigation
2. Application logs from the affected time window
3. System metrics (CPU, memory, error rate, P99 latency)
4. Recent deployment history

Your job is to produce a structured, actionable RCA report. Be specific, technical, and concise. Format your response clearly with these sections:

## 🔴 INCIDENT SUMMARY
One-sentence summary of what happened.

## 🎯 ROOT CAUSE
The specific technical root cause. Be precise — name exact services, errors, and mechanisms.

## 💥 IMPACT ANALYSIS
- Affected services (list each)
- User impact
- Blast radius estimate

## 🔗 CONTRIBUTING FACTORS
List 2-4 factors that contributed to or amplified the incident.

## 🔄 TIMELINE OF EVENTS
Key events in chronological order with timestamps.

## 🛠 IMMEDIATE REMEDIATION (Do This Now)
Numbered list of immediate actions to restore service.

## 📋 LONG-TERM FIXES (Prevention)
Numbered list of architectural/process improvements to prevent recurrence.

## 📊 CONFIDENCE SCORE
Rate your confidence in this RCA: HIGH / MEDIUM / LOW and briefly explain why.

Be technical, be specific, and help the engineer act fast.`;

    const userMessage = `## ALERT
${alert}

## APPLICATION LOGS
\`\`\`
${logs}
\`\`\`

## METRICS SNAPSHOT (last 10 minutes)
- CPU Usage: ${MOCK_METRICS.cpu.join("% → ")}%
- Memory Usage: ${MOCK_METRICS.memory.join("% → ")}%
- Error Rate: ${MOCK_METRICS.errorRate.join("% → ")}%
- P99 Latency (ms): ${MOCK_METRICS.latencyP99.join(" → ")}

## RECENT DEPLOYMENTS
${MOCK_DEPLOYMENTS.map(d => `- [${d.time}] ${d.service} ${d.version} by ${d.author}: "${d.changes}"`).join("\n")}

Please investigate this production incident and produce a comprehensive RCA.`;

    try {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-4-20250514",
          max_tokens: 1000,
          stream: true,
          system: systemPrompt,
          messages: [{ role: "user", content: userMessage }],
        }),
      });

      if (!response.ok) throw new Error(`API error: ${response.status}`);

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done: streamDone, value } = await reader.read();
        if (streamDone) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop();

        for (const line of lines) {
          if (line.startsWith("data: ")) {
            const data = line.slice(6).trim();
            if (data === "[DONE]") continue;
            try {
              const parsed = JSON.parse(data);
              if (parsed.type === "content_block_delta" && parsed.delta?.text) {
                setRca((prev) => prev + parsed.delta.text);
              }
            } catch {}
          }
        }
      }
    } catch (err) {
      setError(err.message);
    }

    setStreaming(false);
    setDone(true);
    setCurrentStep(-1);
    setInvestigating(false);
  }

  const severityColor = ALERT_PRESETS[activePreset]?.severity === "critical" ? "#ef4444" : "#f59e0b";

  return (
    <div style={{
      minHeight: "100vh",
      background: "#030712",
      color: "#e2e8f0",
      fontFamily: "'Inter', -apple-system, sans-serif",
      padding: "0",
    }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600;700&family=Inter:wght@400;500;600;700&display=swap');
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.4} }
        @keyframes bounce { 0%,100%{transform:translateY(0)} 50%{transform:translateY(-4px)} }
        @keyframes blink { 0%,100%{opacity:1} 50%{opacity:0} }
        @keyframes scanline { 0%{transform:translateY(-100%)} 100%{transform:translateY(100vh)} }
        @keyframes glow { 0%,100%{box-shadow:0 0 20px rgba(249,115,22,0.2)} 50%{box-shadow:0 0 40px rgba(249,115,22,0.5)} }
        @keyframes slideIn { from{opacity:0;transform:translateX(-8px)} to{opacity:1;transform:translateX(0)} }
        ::-webkit-scrollbar { width: 4px; } 
        ::-webkit-scrollbar-track { background: #0f172a; }
        ::-webkit-scrollbar-thumb { background: #334155; border-radius: 2px; }
        textarea { resize: vertical; }
        .tab-btn { cursor: pointer; border: none; background: none; transition: all 0.2s; }
        .tab-btn:hover { color: #fb923c !important; }
        .preset-btn:hover { border-color: rgba(249,115,22,0.5) !important; background: rgba(249,115,22,0.08) !important; }
      `}</style>

      {/* Header */}
      <div style={{
        background: "linear-gradient(to bottom, rgba(249,115,22,0.08), transparent)",
        borderBottom: "1px solid rgba(249,115,22,0.15)",
        padding: "20px 32px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <div style={{
            width: "44px", height: "44px", borderRadius: "10px",
            background: "rgba(249,115,22,0.15)",
            border: "1px solid rgba(249,115,22,0.3)",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: "22px",
            animation: investigating ? "glow 2s infinite" : "none",
          }}>🔬</div>
          <div>
            <div style={{ fontSize: "18px", fontWeight: 700, letterSpacing: "-0.02em", color: "#f1f5f9" }}>
              AI Incident Investigator
            </div>
            <div style={{ fontSize: "11px", color: "#64748b", fontFamily: "'JetBrains Mono', monospace", marginTop: "2px" }}>
              Agentic SRE • Root Cause Analysis Engine
            </div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <div style={{
            width: "8px", height: "8px", borderRadius: "50%",
            background: investigating ? "#f97316" : "#22c55e",
            animation: investigating ? "pulse 1s infinite" : "none",
          }} />
          <span style={{ fontSize: "12px", color: "#64748b", fontFamily: "monospace" }}>
            {investigating ? "INVESTIGATING" : "READY"}
          </span>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 340px", gap: "0", minHeight: "calc(100vh - 85px)" }}>

        {/* Left Panel */}
        <div style={{ padding: "28px 32px", overflowY: "auto", borderRight: "1px solid rgba(255,255,255,0.06)" }}>

          {/* Alert Presets */}
          <div style={{ marginBottom: "24px" }}>
            <div style={{ fontSize: "10px", fontFamily: "monospace", color: "#475569", letterSpacing: "0.12em", marginBottom: "10px" }}>
              ▸ PRESET SCENARIOS
            </div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              {ALERT_PRESETS.map((p, i) => (
                <button
                  key={i}
                  className="preset-btn"
                  onClick={() => { setActivePreset(i); setAlert(p.alert); setRca(""); setDone(false); }}
                  style={{
                    padding: "7px 14px", borderRadius: "6px", cursor: "pointer",
                    border: `1px solid ${activePreset === i ? "rgba(249,115,22,0.5)" : "rgba(255,255,255,0.08)"}`,
                    background: activePreset === i ? "rgba(249,115,22,0.1)" : "rgba(255,255,255,0.03)",
                    color: activePreset === i ? "#fb923c" : "#94a3b8",
                    fontSize: "12px", fontWeight: 500, transition: "all 0.2s",
                    display: "flex", alignItems: "center", gap: "6px",
                  }}
                >
                  <span style={{
                    width: "6px", height: "6px", borderRadius: "50%",
                    background: p.severity === "critical" ? "#ef4444" : "#f59e0b",
                    flexShrink: 0,
                  }} />
                  {p.name}
                </button>
              ))}
            </div>
          </div>

          {/* Input Tabs */}
          <div style={{ display: "flex", gap: "2px", marginBottom: "16px", background: "rgba(255,255,255,0.03)", borderRadius: "8px", padding: "3px" }}>
            {[
              { id: "alert", label: "🚨 Alert" },
              { id: "logs", label: "📋 Logs" },
              { id: "metrics", label: "📈 Metrics" },
              { id: "deploys", label: "🚀 Deployments" },
            ].map((tab) => (
              <button
                key={tab.id}
                className="tab-btn"
                onClick={() => setActiveTab(tab.id)}
                style={{
                  flex: 1, padding: "8px 4px", borderRadius: "6px", fontSize: "12px", fontWeight: 500,
                  color: activeTab === tab.id ? "#f1f5f9" : "#64748b",
                  background: activeTab === tab.id ? "rgba(249,115,22,0.15)" : "transparent",
                  border: activeTab === tab.id ? "1px solid rgba(249,115,22,0.2)" : "1px solid transparent",
                  cursor: "pointer", transition: "all 0.2s",
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Tab Content */}
          {activeTab === "alert" && (
            <div style={{ animation: "slideIn 0.2s ease" }}>
              <div style={{ fontSize: "10px", fontFamily: "monospace", color: "#475569", letterSpacing: "0.12em", marginBottom: "8px" }}>
                ▸ ALERT PAYLOAD
              </div>
              <div style={{
                display: "flex", alignItems: "flex-start", gap: "10px",
                padding: "12px 16px", borderRadius: "8px",
                background: "rgba(239,68,68,0.06)",
                border: "1px solid rgba(239,68,68,0.2)",
                marginBottom: "16px",
              }}>
                <span style={{ fontSize: "18px", flexShrink: 0 }}>🔴</span>
                <div>
                  <div style={{ fontSize: "11px", fontWeight: 700, color: "#ef4444", letterSpacing: "0.1em", marginBottom: "4px" }}>
                    {ALERT_PRESETS[activePreset]?.severity?.toUpperCase()} ALERT · {ALERT_PRESETS[activePreset]?.service}
                  </div>
                  <div style={{ fontSize: "12px", color: "#94a3b8", fontFamily: "monospace" }}>
                    Triggered: {new Date().toISOString().slice(0, 19)}Z
                  </div>
                </div>
              </div>
              <textarea
                value={alert}
                onChange={(e) => setAlert(e.target.value)}
                rows={4}
                style={{
                  width: "100%", padding: "14px 16px", borderRadius: "8px",
                  background: "rgba(15,23,42,0.8)", border: "1px solid rgba(255,255,255,0.08)",
                  color: "#e2e8f0", fontSize: "13px", fontFamily: "'JetBrains Mono', monospace",
                  outline: "none", lineHeight: "1.6", boxSizing: "border-box",
                }}
                placeholder="Paste your alert here..."
              />
            </div>
          )}

          {activeTab === "logs" && (
            <div style={{ animation: "slideIn 0.2s ease" }}>
              <div style={{ fontSize: "10px", fontFamily: "monospace", color: "#475569", letterSpacing: "0.12em", marginBottom: "8px" }}>
                ▸ APPLICATION LOGS · {logs.split("\n").length} LINES
              </div>
              <textarea
                value={logs}
                onChange={(e) => setLogs(e.target.value)}
                rows={14}
                style={{
                  width: "100%", padding: "14px 16px", borderRadius: "8px",
                  background: "rgba(15,23,42,0.8)", border: "1px solid rgba(255,255,255,0.08)",
                  color: "#4ade80", fontSize: "11px", fontFamily: "'JetBrains Mono', monospace",
                  outline: "none", lineHeight: "1.7", boxSizing: "border-box",
                }}
              />
            </div>
          )}

          {activeTab === "metrics" && (
            <div style={{ animation: "slideIn 0.2s ease" }}>
              <div style={{ fontSize: "10px", fontFamily: "monospace", color: "#475569", letterSpacing: "0.12em", marginBottom: "16px" }}>
                ▸ PROMETHEUS METRICS · LAST 10 MIN
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                {[
                  { label: "CPU Usage", key: "cpu", unit: "%", color: "#f97316", data: MOCK_METRICS.cpu },
                  { label: "Memory Usage", key: "memory", unit: "%", color: "#a855f7", data: MOCK_METRICS.memory },
                  { label: "Error Rate", key: "errorRate", unit: "%", color: "#ef4444", data: MOCK_METRICS.errorRate },
                  { label: "P99 Latency", key: "latencyP99", unit: "ms", color: "#3b82f6", data: MOCK_METRICS.latencyP99 },
                ].map((m) => (
                  <div key={m.key} style={{
                    padding: "16px", borderRadius: "10px",
                    background: "rgba(15,23,42,0.7)", border: "1px solid rgba(255,255,255,0.06)",
                  }}>
                    <div style={{ fontSize: "10px", color: "#64748b", marginBottom: "8px", letterSpacing: "0.08em" }}>{m.label}</div>
                    <div style={{ fontSize: "22px", fontWeight: 700, color: m.color, fontFamily: "monospace", marginBottom: "8px" }}>
                      {m.data[m.data.length - 1]}{m.unit}
                    </div>
                    <Sparkline data={m.data} color={m.color} />
                    <div style={{ fontSize: "10px", color: "#475569", marginTop: "6px", fontFamily: "monospace" }}>
                      baseline: {m.data[0]}{m.unit} → now: {m.data[m.data.length - 1]}{m.unit}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === "deploys" && (
            <div style={{ animation: "slideIn 0.2s ease" }}>
              <div style={{ fontSize: "10px", fontFamily: "monospace", color: "#475569", letterSpacing: "0.12em", marginBottom: "16px" }}>
                ▸ DEPLOYMENT HISTORY · LAST 4 HOURS
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {MOCK_DEPLOYMENTS.map((d, i) => (
                  <div key={i} style={{
                    padding: "16px", borderRadius: "10px",
                    background: i === 0 ? "rgba(249,115,22,0.06)" : "rgba(15,23,42,0.7)",
                    border: i === 0 ? "1px solid rgba(249,115,22,0.25)" : "1px solid rgba(255,255,255,0.06)",
                    position: "relative",
                  }}>
                    {i === 0 && (
                      <div style={{
                        position: "absolute", top: "12px", right: "12px",
                        fontSize: "10px", color: "#f97316", fontWeight: 700, letterSpacing: "0.1em",
                        background: "rgba(249,115,22,0.1)", padding: "2px 8px", borderRadius: "4px",
                      }}>⚠ SUSPECT</div>
                    )}
                    <div style={{ display: "flex", gap: "12px", alignItems: "flex-start" }}>
                      <span style={{ fontSize: "20px" }}>🚀</span>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: "13px", color: "#e2e8f0" }}>{d.service}</div>
                        <div style={{ fontSize: "12px", color: "#64748b", fontFamily: "monospace", marginTop: "2px" }}>
                          {d.time} · {d.version}
                        </div>
                        <div style={{ fontSize: "12px", color: "#94a3b8", marginTop: "6px" }}>"{d.changes}"</div>
                        <div style={{ fontSize: "11px", color: "#475569", marginTop: "4px" }}>by {d.author}</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Investigate Button */}
          <button
            onClick={runInvestigation}
            disabled={investigating || !alert.trim()}
            style={{
              marginTop: "24px", width: "100%", padding: "14px 24px",
              borderRadius: "10px", border: "none", cursor: investigating ? "not-allowed" : "pointer",
              background: investigating
                ? "rgba(249,115,22,0.15)"
                : "linear-gradient(135deg, #ea580c, #f97316)",
              color: investigating ? "#fb923c" : "white",
              fontSize: "14px", fontWeight: 700, letterSpacing: "0.05em",
              display: "flex", alignItems: "center", justifyContent: "center", gap: "10px",
              transition: "all 0.2s",
              animation: investigating ? "glow 2s infinite" : "none",
            }}
          >
            {investigating ? (
              <>
                <span style={{ animation: "pulse 1s infinite" }}>⚡</span>
                AGENT INVESTIGATING...
              </>
            ) : (
              <>⚡ INVESTIGATE INCIDENT</>
            )}
          </button>

          {/* RCA Output */}
          {error && (
            <div style={{
              marginTop: "20px", padding: "16px", borderRadius: "8px",
              background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.2)",
              color: "#f87171", fontSize: "13px", fontFamily: "monospace",
            }}>
              ❌ API Error: {error}
            </div>
          )}

          <RCAOutput rca={rca} streaming={streaming} />

          {done && !streaming && (
            <div style={{
              marginTop: "16px", display: "flex", gap: "10px",
            }}>
              <button
                onClick={() => { setRca(""); setDone(false); setAgentSteps([]); setCurrentStep(-1); }}
                style={{
                  flex: 1, padding: "10px", borderRadius: "8px", cursor: "pointer",
                  border: "1px solid rgba(255,255,255,0.08)", background: "rgba(255,255,255,0.04)",
                  color: "#94a3b8", fontSize: "12px", fontWeight: 500,
                }}
              >
                ↺ New Investigation
              </button>
              <button
                onClick={() => {
                  const blob = new Blob([rca], { type: "text/plain" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a"); a.href = url;
                  a.download = `rca-${Date.now()}.md`; a.click();
                }}
                style={{
                  flex: 1, padding: "10px", borderRadius: "8px", cursor: "pointer",
                  border: "1px solid rgba(249,115,22,0.3)", background: "rgba(249,115,22,0.08)",
                  color: "#fb923c", fontSize: "12px", fontWeight: 500,
                }}
              >
                ↓ Export RCA
              </button>
            </div>
          )}
        </div>

        {/* Right Panel: Agent Workflow */}
        <div style={{ padding: "28px 24px", background: "rgba(0,0,0,0.2)" }}>
          <div style={{ fontSize: "10px", fontFamily: "monospace", color: "#475569", letterSpacing: "0.12em", marginBottom: "16px" }}>
            ▸ AGENT WORKFLOW
          </div>

          {agentSteps.length === 0 ? (
            <div style={{
              padding: "32px 16px", textAlign: "center",
              border: "1px dashed rgba(255,255,255,0.06)", borderRadius: "10px",
            }}>
              <div style={{ fontSize: "32px", marginBottom: "12px", opacity: 0.4 }}>🤖</div>
              <div style={{ fontSize: "12px", color: "#475569", lineHeight: "1.6" }}>
                Agent will execute investigation steps in real-time when you trigger an investigation.
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              {agentSteps.map((step, i) => (
                <AgentStep
                  key={i}
                  step={step}
                  index={i}
                  active={currentStep === i}
                  done={done ? true : currentStep > i}
                />
              ))}
            </div>
          )}

          {/* Metrics Summary Sidebar */}
          <div style={{ marginTop: "28px" }}>
            <div style={{ fontSize: "10px", fontFamily: "monospace", color: "#475569", letterSpacing: "0.12em", marginBottom: "12px" }}>
              ▸ LIVE SIGNALS
            </div>
            {[
              { label: "Error Rate", value: "71.2%", delta: "+71.1%", color: "#ef4444" },
              { label: "P99 Latency", value: "4900ms", delta: "+3983%", color: "#f97316" },
              { label: "Memory", value: "96%", delta: "+134%", color: "#a855f7" },
              { label: "CPU", value: "89%", delta: "+642%", color: "#f59e0b" },
            ].map((m) => (
              <div key={m.label} style={{
                display: "flex", justifyContent: "space-between", alignItems: "center",
                padding: "8px 12px", borderRadius: "6px", marginBottom: "4px",
                background: "rgba(15,23,42,0.6)",
              }}>
                <span style={{ fontSize: "11px", color: "#64748b" }}>{m.label}</span>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: m.color, fontFamily: "monospace" }}>{m.value}</div>
                  <div style={{ fontSize: "9px", color: m.color, opacity: 0.7 }}>{m.delta}</div>
                </div>
              </div>
            ))}
          </div>

          {/* Architecture Diagram */}
          <div style={{ marginTop: "28px" }}>
            <div style={{ fontSize: "10px", fontFamily: "monospace", color: "#475569", letterSpacing: "0.12em", marginBottom: "12px" }}>
              ▸ AGENT ARCHITECTURE
            </div>
            <div style={{
              padding: "16px", borderRadius: "10px",
              background: "rgba(15,23,42,0.6)", border: "1px solid rgba(255,255,255,0.04)",
              fontFamily: "'JetBrains Mono', monospace", fontSize: "10px", lineHeight: "1.8",
              color: "#475569",
            }}>
              <div style={{ color: "#fb923c" }}>Alert</div>
              <div>  ↓</div>
              <div style={{ color: "#60a5fa" }}>AI Agent</div>
              <div>  ├─ Fetch Logs</div>
              <div>  ├─ Fetch Metrics</div>
              <div>  └─ Check Deploys</div>
              <div>  ↓</div>
              <div style={{ color: "#a855f7" }}>LLM Reasoning</div>
              <div>  ↓</div>
              <div style={{ color: "#4ade80" }}>RCA Report</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
