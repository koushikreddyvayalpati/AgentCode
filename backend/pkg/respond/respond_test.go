package respond

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestJSON(t *testing.T) {
	t.Run("sets content type and status", func(t *testing.T) {
		w := httptest.NewRecorder()
		JSON(w, http.StatusOK, map[string]string{"key": "value"})

		if ct := w.Header().Get("Content-Type"); ct != "application/json" {
			t.Errorf("Content-Type = %q, want application/json", ct)
		}
		if w.Code != http.StatusOK {
			t.Errorf("status = %d, want %d", w.Code, http.StatusOK)
		}
	})

	t.Run("encodes body correctly", func(t *testing.T) {
		w := httptest.NewRecorder()
		JSON(w, http.StatusCreated, map[string]any{"score": 85, "status": "pass"})

		var got map[string]any
		if err := json.NewDecoder(w.Body).Decode(&got); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		if got["score"] != float64(85) {
			t.Errorf("score = %v, want 85", got["score"])
		}
		if got["status"] != "pass" {
			t.Errorf("status = %v, want pass", got["status"])
		}
	})
}

func TestError(t *testing.T) {
	t.Run("wraps message in error key", func(t *testing.T) {
		w := httptest.NewRecorder()
		Error(w, http.StatusBadRequest, "content too long")

		if w.Code != http.StatusBadRequest {
			t.Errorf("status = %d, want %d", w.Code, http.StatusBadRequest)
		}

		var got map[string]string
		if err := json.NewDecoder(w.Body).Decode(&got); err != nil {
			t.Fatalf("decode: %v", err)
		}
		if got["error"] != "content too long" {
			t.Errorf("error = %q, want %q", got["error"], "content too long")
		}
	})

	t.Run("402 tier required", func(t *testing.T) {
		w := httptest.NewRecorder()
		Error(w, http.StatusPaymentRequired, "pro subscription required")
		if w.Code != http.StatusPaymentRequired {
			t.Errorf("status = %d, want 402", w.Code)
		}
	})
}

func TestNoContent(t *testing.T) {
	w := httptest.NewRecorder()
	NoContent(w)
	if w.Code != http.StatusNoContent {
		t.Errorf("status = %d, want %d", w.Code, http.StatusNoContent)
	}
}
