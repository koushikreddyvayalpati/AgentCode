// Package metrics defines all Prometheus collectors and exposes them on a
// dedicated /metrics endpoint.
//
// Naming convention follows Prometheus best practice:
//   <subsystem>_<noun>_<unit>
//   agentcode_http_requests_total       (counter, with labels)
//   agentcode_http_request_duration_seconds (histogram)
//   agentcode_claude_calls_total        (counter, labels: result)
//   agentcode_claude_tokens_total       (counter, labels: kind=input|output)
//   agentcode_queue_depth               (gauge, labels: queue)
//   agentcode_circuit_state             (gauge, labels: name; 0=closed,1=half,2=open)
//
// All metrics are package-globals because the labels are bounded and the
// runtime cost of registration is paid once at startup. This keeps call
// sites (http handler middleware, claude client, worker) tiny.
package metrics

import (
	"net/http"
	"strconv"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// HTTPRequests counts HTTP responses by route + status.
// Use route templates ("/api/v1/problems/{slug}") not concrete URLs to keep
// cardinality bounded — otherwise every problem-slug becomes a separate label.
var HTTPRequests = prometheus.NewCounterVec(
	prometheus.CounterOpts{
		Name: "agentcode_http_requests_total",
		Help: "HTTP requests served, labelled by route template, method, and status.",
	},
	[]string{"route", "method", "status"},
)

// HTTPDuration tracks request latency. Buckets cover the realistic API
// envelope: 5ms (p50 hot cache) to 30s (Claude eval upper bound).
var HTTPDuration = prometheus.NewHistogramVec(
	prometheus.HistogramOpts{
		Name:    "agentcode_http_request_duration_seconds",
		Help:    "HTTP request latency in seconds.",
		Buckets: []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30},
	},
	[]string{"route", "method"},
)

// ClaudeCalls counts every Claude API call by outcome.
// result ∈ { ok, rate_limited, timeout, circuit_open, error }
var ClaudeCalls = prometheus.NewCounterVec(
	prometheus.CounterOpts{
		Name: "agentcode_claude_calls_total",
		Help: "Claude API calls by outcome.",
	},
	[]string{"result"},
)

// ClaudeTokens tracks Anthropic billing units to alert on cost spikes.
var ClaudeTokens = prometheus.NewCounterVec(
	prometheus.CounterOpts{
		Name: "agentcode_claude_tokens_total",
		Help: "Claude tokens consumed, labelled input vs output.",
	},
	[]string{"kind"},
)

// QueueDepth is a gauge updated periodically by the worker.
// queue ∈ { main, dead_letter }
var QueueDepth = prometheus.NewGaugeVec(
	prometheus.GaugeOpts{
		Name: "agentcode_queue_depth",
		Help: "Current depth of submission queues.",
	},
	[]string{"queue"},
)

// SandboxRuns counts E2B / Pyodide invocations by runtime + outcome.
var SandboxRuns = prometheus.NewCounterVec(
	prometheus.CounterOpts{
		Name: "agentcode_sandbox_runs_total",
		Help: "Sandbox executions.",
	},
	[]string{"runtime", "result"},
)

// Register attaches all collectors to the default Prometheus registry.
// Call once from main; double-registration panics (Prometheus's behaviour).
func Register() {
	prometheus.MustRegister(
		HTTPRequests, HTTPDuration,
		ClaudeCalls, ClaudeTokens,
		QueueDepth, SandboxRuns,
	)
}

// Handler returns the standard /metrics handler suitable for chi or net/http.
// Mount on an internal port (6060) or the public router; promhttp respects
// gzip and OpenMetrics formats automatically.
func Handler() http.Handler {
	return promhttp.Handler()
}

// HTTPMiddleware records request count + duration for every route it wraps.
// Use AFTER chi's RouteContext is populated so we can read the matched
// pattern (/api/v1/problems/{slug}) instead of the raw URL — keeps label
// cardinality bounded.
func HTTPMiddleware(routePattern func(*http.Request) string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			rec := &statusRecorder{ResponseWriter: w, status: 200}
			next.ServeHTTP(rec, r)
			route := routePattern(r)
			if route == "" {
				route = "unknown"
			}
			HTTPRequests.WithLabelValues(route, r.Method, strconv.Itoa(rec.status)).Inc()
			HTTPDuration.WithLabelValues(route, r.Method).Observe(time.Since(start).Seconds())
		})
	}
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(c int) {
	s.status = c
	s.ResponseWriter.WriteHeader(c)
}

// Flush forwards to the underlying writer so SSE / streaming handlers work.
// Without this, w.(http.Flusher) returns false and the interview Respond
// handler returns 500 "streaming not supported" before any data is sent.
func (s *statusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}
