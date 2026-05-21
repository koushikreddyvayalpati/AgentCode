package respond

import (
	"encoding/json"
	"log/slog"
	"net/http"
)

// JSON writes status + JSON body. WriteHeader is called before json.Encoder.Encode,
// so if encoding fails we cannot change the status code — we log and return.
// Calling http.Error after WriteHeader causes a "superfluous response.WriteHeader" warning
// and potentially a corrupted response body; the original version did exactly that.
func JSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(data); err != nil {
		// Headers already sent — can't change the status. Log and move on.
		slog.Error("respond.JSON encode failed", "err", err)
	}
}

func Error(w http.ResponseWriter, status int, msg string) {
	JSON(w, status, map[string]string{"error": msg})
}

func NoContent(w http.ResponseWriter) {
	w.WriteHeader(http.StatusNoContent)
}
