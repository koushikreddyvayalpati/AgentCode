package auth

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"fmt"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// base64URLNoPad — RFC 7515 base64url without `=` padding. Used for JWK
// `n` and `e` fields, which spec-mandates the unpadded form.
func base64URLNoPad(b []byte) string {
	return base64.RawURLEncoding.EncodeToString(b)
}

type Claims struct {
	UserID   string `json:"user_id"`
	Username string `json:"username"`
	Tier     string `json:"tier"`
	jwt.RegisteredClaims
}

// JWTManager supports key rotation via a stable Key ID (`kid`) in every
// signed token's header. The signing key is "current"; verification falls
// back to a "previous" key so tokens minted before a rotation remain valid
// until they naturally expire (15-min TTL means full rollover in ≤15 min).
//
// Rotation procedure:
//   1. Generate new RSA keypair offline
//   2. Set JWT_PRIVATE_KEY_NEXT + JWT_PUBLIC_KEY_NEXT env vars
//   3. Restart API; new key becomes "next" (verify-only)
//   4. After 15+ min, promote: move next → current, old → previous
//   5. After another 15 min, drop previous entirely
type JWTManager struct {
	current  keyPair  // signs new tokens; also verifies
	previous *keyPair // verify-only, for tokens signed before the last rotation
}

type keyPair struct {
	kid        string // header "kid" — short, stable across processes
	privateKey *rsa.PrivateKey
	publicKey  *rsa.PublicKey
}

// kidFor produces a deterministic 16-char Key ID from the public key bytes.
// Stable across processes (same key → same kid), so the JWKS endpoint and
// signing path agree without a separate registration step. Truncated SHA-256
// of the DER encoding — collision-resistant at this length for our key set.
func kidFor(pub *rsa.PublicKey) string {
	der, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return "primary"
	}
	sum := sha256.Sum256(der)
	return hex.EncodeToString(sum[:])[:16]
}

func NewJWTManager(privateKeyPEM, publicKeyPEM string) (*JWTManager, error) {
	kp, err := parseKeyPair(privateKeyPEM, publicKeyPEM)
	if err != nil {
		return nil, err
	}
	return &JWTManager{current: *kp}, nil
}

// WithPreviousKey installs a verify-only key for rotation grace. Tokens
// signed before the rotation continue to validate until they expire.
func (m *JWTManager) WithPreviousKey(privateKeyPEM, publicKeyPEM string) (*JWTManager, error) {
	if strings.TrimSpace(publicKeyPEM) == "" {
		return m, nil // no previous key configured — fine
	}
	kp, err := parseKeyPair(privateKeyPEM, publicKeyPEM)
	if err != nil {
		return nil, fmt.Errorf("previous key: %w", err)
	}
	m.previous = kp
	return m, nil
}

func parseKeyPair(privateKeyPEM, publicKeyPEM string) (*keyPair, error) {
	// Support \n literals in env vars
	privateKeyPEM = strings.ReplaceAll(privateKeyPEM, `\n`, "\n")
	publicKeyPEM = strings.ReplaceAll(publicKeyPEM, `\n`, "\n")

	var privKey *rsa.PrivateKey
	if strings.TrimSpace(privateKeyPEM) != "" {
		privBlock, _ := pem.Decode([]byte(privateKeyPEM))
		if privBlock == nil {
			return nil, fmt.Errorf("decode private key PEM")
		}
		pk, err := x509.ParsePKCS1PrivateKey(privBlock.Bytes)
		if err != nil {
			key, err2 := x509.ParsePKCS8PrivateKey(privBlock.Bytes)
			if err2 != nil {
				return nil, fmt.Errorf("parse private key: %w", err)
			}
			var ok bool
			pk, ok = key.(*rsa.PrivateKey)
			if !ok {
				return nil, fmt.Errorf("private key is not RSA")
			}
		}
		privKey = pk
	}

	pubBlock, _ := pem.Decode([]byte(publicKeyPEM))
	if pubBlock == nil {
		return nil, fmt.Errorf("decode public key PEM")
	}
	pubKeyIface, err := x509.ParsePKIXPublicKey(pubBlock.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parse public key: %w", err)
	}
	pubKey, ok := pubKeyIface.(*rsa.PublicKey)
	if !ok {
		return nil, fmt.Errorf("public key is not RSA")
	}
	return &keyPair{
		kid:        kidFor(pubKey),
		privateKey: privKey,
		publicKey:  pubKey,
	}, nil
}

// accessTokenTTL is the lifetime of an RS256 access token.
//
// Set to 50 min so a full 45-min mock interview fits inside a single token
// lifetime with buffer — a shorter TTL was expiring mid-session and surfacing
// as "invalid or expired token" during long interviews (the refresh-before-turn
// logic covers active turns, but idle stretches of reading/thinking > TTL still
// expired). 50 min stays short enough that a leaked access token isn't valid
// for hours; hard revocation remains immediate via the opaque refresh token
// (DEL session:{hash} in Redis) rather than relying on this TTL.
const accessTokenTTL = 50 * time.Minute

func (m *JWTManager) Sign(userID, username, tier string) (string, error) {
	return m.SignWithTTL(userID, username, tier, accessTokenTTL)
}

func (m *JWTManager) SignWithTTL(userID, username, tier string, ttl time.Duration) (string, error) {
	claims := Claims{
		UserID:   userID,
		Username: username,
		Tier:     tier,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(ttl)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
			Issuer:    "agentcode",
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	// Embed kid so verifiers (this service after a rotation, or third parties
	// pulling from /.well-known/jwks.json) can pick the right public key.
	token.Header["kid"] = m.current.kid
	return token.SignedString(m.current.privateKey)
}

func (m *JWTManager) Verify(tokenStr string) (*Claims, error) {
	token, err := jwt.ParseWithClaims(tokenStr, &Claims{}, func(t *jwt.Token) (any, error) {
		if _, ok := t.Method.(*jwt.SigningMethodRSA); !ok {
			return nil, fmt.Errorf("unexpected signing method: %v", t.Header["alg"])
		}
		// Pick the key matching this token's kid header. Fall back to the
		// current key when kid is absent (legacy tokens signed before the
		// rotation infra landed — naturally drained within 15 min via expiry).
		kid, _ := t.Header["kid"].(string)
		switch kid {
		case "", m.current.kid:
			return m.current.publicKey, nil
		default:
			if m.previous != nil && kid == m.previous.kid {
				return m.previous.publicKey, nil
			}
			return nil, fmt.Errorf("unknown kid: %s", kid)
		}
	})
	if err != nil {
		return nil, fmt.Errorf("parse token: %w", err)
	}
	claims, ok := token.Claims.(*Claims)
	if !ok || !token.Valid {
		return nil, fmt.Errorf("invalid token claims")
	}
	return claims, nil
}

// JWKS returns the current (and previous, if configured) public keys in the
// RFC 7517 JSON Web Key Set format. Served at /.well-known/jwks.json so
// third-party services validating our tokens (e.g. a Supabase Row-Level
// Security policy, a serverless function calling our API) can fetch the
// keys instead of pinning a static PEM. Caching is safe at 1h — kid changes
// only on rotation, which is rare and deliberate.
func (m *JWTManager) JWKS() map[string]any {
	keys := []map[string]any{jwkFromRSA(m.current)}
	if m.previous != nil {
		keys = append(keys, jwkFromRSA(*m.previous))
	}
	return map[string]any{"keys": keys}
}

func jwkFromRSA(kp keyPair) map[string]any {
	// RFC 7517 + 7518: RSA public key as JWK.
	//   n = modulus (base64url-encoded, no padding)
	//   e = exponent (base64url-encoded, no padding; almost always "AQAB" = 65537)
	return map[string]any{
		"kty": "RSA",
		"use": "sig",
		"alg": "RS256",
		"kid": kp.kid,
		"n":   base64URLUint(kp.publicKey.N.Bytes()),
		"e":   base64URLUint(bigEndianExp(kp.publicKey.E)),
	}
}

// base64URLUint encodes bytes without padding per RFC 7518 §6.3.1.1.
func base64URLUint(b []byte) string {
	// Trim leading zeros — JWK requires the minimal unsigned-int representation.
	for len(b) > 0 && b[0] == 0 {
		b = b[1:]
	}
	return base64URLNoPad(b)
}

// bigEndianExp converts an RSA public exponent (typically 65537) to its
// minimum big-endian byte representation.
func bigEndianExp(e int) []byte {
	if e == 0 {
		return []byte{0}
	}
	var out []byte
	for e > 0 {
		out = append([]byte{byte(e & 0xff)}, out...)
		e >>= 8
	}
	return out
}

// GenerateRefreshToken returns (raw token, hashed token for storage).
func GenerateRefreshToken() (raw, hashed string, err error) {
	b := make([]byte, 32)
	if _, err = rand.Read(b); err != nil {
		return "", "", fmt.Errorf("generate random bytes: %w", err)
	}
	raw = hex.EncodeToString(b)
	sum := sha256.Sum256([]byte(raw))
	hashed = hex.EncodeToString(sum[:])
	return raw, hashed, nil
}

func HashRefreshToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}
