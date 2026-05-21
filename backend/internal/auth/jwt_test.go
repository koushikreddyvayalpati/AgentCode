package auth

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"strings"
	"testing"
)

// generateTestKeys creates a fresh RSA key pair for testing.
func generateTestKeys(t *testing.T) (privatePEM, publicPEM string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate RSA key: %v", err)
	}

	privBytes := x509.MarshalPKCS1PrivateKey(key)
	privPEM := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: privBytes})

	pubBytes, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatalf("marshal public key: %v", err)
	}
	pubPEM := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubBytes})

	return string(privPEM), string(pubPEM)
}

func TestNewJWTManager(t *testing.T) {
	t.Run("valid keys", func(t *testing.T) {
		priv, pub := generateTestKeys(t)
		mgr, err := NewJWTManager(priv, pub)
		if err != nil {
			t.Fatalf("NewJWTManager: %v", err)
		}
		if mgr == nil {
			t.Fatal("expected non-nil manager")
		}
	})

	t.Run("supports \\n escaped keys from env vars", func(t *testing.T) {
		priv, pub := generateTestKeys(t)
		// Simulate how env vars store newlines
		escapedPriv := strings.ReplaceAll(priv, "\n", `\n`)
		escapedPub := strings.ReplaceAll(pub, "\n", `\n`)
		mgr, err := NewJWTManager(escapedPriv, escapedPub)
		if err != nil {
			t.Fatalf("NewJWTManager with escaped keys: %v", err)
		}
		if mgr == nil {
			t.Fatal("expected non-nil manager")
		}
	})

	t.Run("invalid private key", func(t *testing.T) {
		_, pub := generateTestKeys(t)
		_, err := NewJWTManager("not-a-pem", pub)
		if err == nil {
			t.Fatal("expected error for invalid private key")
		}
	})

	t.Run("invalid public key", func(t *testing.T) {
		priv, _ := generateTestKeys(t)
		_, err := NewJWTManager(priv, "not-a-pem")
		if err == nil {
			t.Fatal("expected error for invalid public key")
		}
	})
}

func TestSignAndVerify(t *testing.T) {
	priv, pub := generateTestKeys(t)
	mgr, err := NewJWTManager(priv, pub)
	if err != nil {
		t.Fatalf("NewJWTManager: %v", err)
	}

	t.Run("round-trip sign and verify", func(t *testing.T) {
		token, err := mgr.Sign("user-123", "alice", "free")
		if err != nil {
			t.Fatalf("Sign: %v", err)
		}
		if token == "" {
			t.Fatal("expected non-empty token")
		}

		claims, err := mgr.Verify(token)
		if err != nil {
			t.Fatalf("Verify: %v", err)
		}
		if claims.UserID != "user-123" {
			t.Errorf("UserID = %q, want %q", claims.UserID, "user-123")
		}
		if claims.Username != "alice" {
			t.Errorf("Username = %q, want %q", claims.Username, "alice")
		}
		if claims.Tier != "free" {
			t.Errorf("Tier = %q, want %q", claims.Tier, "free")
		}
		if claims.Issuer != "agentcode" {
			t.Errorf("Issuer = %q, want agentcode", claims.Issuer)
		}
	})

	t.Run("pro tier preserved", func(t *testing.T) {
		token, err := mgr.Sign("user-456", "bob", "pro")
		if err != nil {
			t.Fatalf("Sign: %v", err)
		}
		claims, err := mgr.Verify(token)
		if err != nil {
			t.Fatalf("Verify: %v", err)
		}
		if claims.Tier != "pro" {
			t.Errorf("Tier = %q, want pro", claims.Tier)
		}
	})

	t.Run("tampered token fails verification", func(t *testing.T) {
		token, _ := mgr.Sign("user-123", "alice", "free")
		tampered := token[:len(token)-10] + "AAAAAAAAAA"
		_, err := mgr.Verify(tampered)
		if err == nil {
			t.Fatal("expected error for tampered token")
		}
	})

	t.Run("wrong key fails verification", func(t *testing.T) {
		priv2, pub2 := generateTestKeys(t)
		mgr2, _ := NewJWTManager(priv2, pub2)

		// Sign with mgr2, verify with mgr (different public key)
		token, _ := mgr2.Sign("user-123", "alice", "free")
		_, err := mgr.Verify(token)
		if err == nil {
			t.Fatal("expected error when verifying with wrong public key")
		}
	})

	t.Run("empty token fails", func(t *testing.T) {
		_, err := mgr.Verify("")
		if err == nil {
			t.Fatal("expected error for empty token")
		}
	})
}

func TestGenerateRefreshToken(t *testing.T) {
	t.Run("returns different tokens each call", func(t *testing.T) {
		raw1, hash1, err := GenerateRefreshToken()
		if err != nil {
			t.Fatalf("GenerateRefreshToken: %v", err)
		}
		raw2, hash2, err := GenerateRefreshToken()
		if err != nil {
			t.Fatalf("GenerateRefreshToken: %v", err)
		}

		if raw1 == raw2 {
			t.Error("expected different raw tokens")
		}
		if hash1 == hash2 {
			t.Error("expected different hashes")
		}
	})

	t.Run("hash is deterministic", func(t *testing.T) {
		raw, hash, err := GenerateRefreshToken()
		if err != nil {
			t.Fatalf("GenerateRefreshToken: %v", err)
		}
		if HashRefreshToken(raw) != hash {
			t.Error("HashRefreshToken(raw) should match hash from GenerateRefreshToken")
		}
	})

	t.Run("raw is 64 hex chars (32 bytes)", func(t *testing.T) {
		raw, _, _ := GenerateRefreshToken()
		if len(raw) != 64 {
			t.Errorf("raw token length = %d, want 64", len(raw))
		}
	})

	t.Run("hash is 64 hex chars (SHA-256)", func(t *testing.T) {
		_, hash, _ := GenerateRefreshToken()
		if len(hash) != 64 {
			t.Errorf("hash length = %d, want 64", len(hash))
		}
	})
}
