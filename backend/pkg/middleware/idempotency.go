package middleware

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/redis/go-redis/v9"
)

// Idempotency middleware — returns the cached response for any POST that
// repeats the same X-Idempotency-Key + body within the TTL window.
//
// Use case: a flaky network causes the client to retry POST /submissions —
// without idempotency we'd run two evals and double-charge tokens. With
// idempotency the second request returns the first response identically.
//
// Storage shape (all under one Redis key per request):
//
//	idem:{user-or-ip}:{key} = {status, body, hash}  TTL 24h
//
// Hash protects against a client reusing a key for a different payload.
// If the new body hash doesn't match, we 409 — explicit "you reused a key
// for a different request" so client bugs surface loudly.

const (
	idempotencyTTL    = 24 * time.Hour
	idempotencyHeader = "X-Idempotency-Key"
)

type idempotentResponse struct {
	Status   int    `json:"status"`
	Body     []byte `json:"body"`
	BodyHash string `json:"hash"`
}

// Idempotency wraps any handler. Only acts on POST/PATCH/PUT requests that
// carry an X-Idempotency-Key header — GETs are naturally idempotent and DELETE
// is the caller's responsibility.
//
// keyFn: how to scope the idempotency key (per-user for authenticated routes,
// per-IP for unauthenticated). Avoids one user reusing another user's key.
func Idempotency(rdb *redis.Client, keyFn func(*http.Request) string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// Bypass for non-mutating verbs.
			if r.Method != http.MethodPost && r.Method != http.MethodPatch && r.Method != http.MethodPut {
				next.ServeHTTP(w, r)
				return
			}

			clientKey := r.Header.Get(idempotencyHeader)
			if clientKey == "" {
				next.ServeHTTP(w, r)
				return
			}

			// Read the body so we can hash it, then re-attach for the handler.
			// 1 MB cap matches the rest of our request limits.
			body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
			if err != nil {
				http.Error(w, "request too large", http.StatusRequestEntityTooLarge)
				return
			}
			_ = r.Body.Close()
			r.Body = io.NopCloser(bytes.NewReader(body))

			h := sha256.Sum256(body)
			bodyHash := hex.EncodeToString(h[:])
			redisKey := fmt.Sprintf("idem:%s:%s", keyFn(r), clientKey)

			ctx := r.Context()
			if cached, err := rdb.Get(ctx, redisKey).Bytes(); err == nil {
				var resp idempotentResponse
				if json.Unmarshal(cached, &resp) == nil {
					// Mismatched body for the same key: tell the client loudly.
					if resp.BodyHash != bodyHash {
						http.Error(w,
							`{"error":"idempotency key reused with different request body"}`,
							http.StatusConflict,
						)
						return
					}
					// Same key, same body — replay the original response.
					w.Header().Set("Content-Type", "application/json")
					w.Header().Set("X-Idempotent-Replay", "true")
					w.WriteHeader(resp.Status)
					_, _ = w.Write(resp.Body)
					return
				}
			}

			// First time: capture the response, then write it through.
			rec := &recordingWriter{ResponseWriter: w, status: 200}
			next.ServeHTTP(rec, r)

			// Only persist 2xx responses — replaying a 5xx would mask transient
			// issues that the client should retry through.
			if rec.status >= 200 && rec.status < 300 {
				blob, _ := json.Marshal(idempotentResponse{
					Status:   rec.status,
					Body:     rec.body.Bytes(),
					BodyHash: bodyHash,
				})
				_ = rdb.Set(ctx, redisKey, blob, idempotencyTTL).Err()
			}
		})
	}
}

// recordingWriter captures the status + body so we can persist it.
// We still stream to the real ResponseWriter so the client gets the response
// in real time — the recording is purely for the cache write.
type recordingWriter struct {
	http.ResponseWriter
	status int
	body   bytes.Buffer
}

func (r *recordingWriter) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (r *recordingWriter) Write(b []byte) (int, error) {
	r.body.Write(b)
	return r.ResponseWriter.Write(b)
}
