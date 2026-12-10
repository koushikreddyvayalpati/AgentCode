package auth

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"github.com/agentcode/backend/pkg/mail"
)

const refreshTokenTTL = 7 * 24 * time.Hour

type User struct {
	ID        string
	Username  string
	AvatarURL string
	Tier      string
}

type Service struct {
	db        *pgxpool.Pool
	rdb       *redis.Client
	jwt       *JWTManager
	oauth     *OAuthClient        // GitHub
	google    *GoogleOAuthClient  // Google
	proEmails map[string]struct{} // case-insensitive set; auto-grant pro tier on signin
	mailer    mail.Mailer         // welcome email on new signup; nil-safe via guard
}

// WithMailer attaches a transactional mailer for welcome emails. Optional —
// when not set, signups still complete; we just don't send the welcome.
func (s *Service) WithMailer(m mail.Mailer) *Service { s.mailer = m; return s }

// sendWelcomeAsync fires the welcome email in a goroutine — auth latency
// must not depend on third-party email delivery. Errors are logged inside
// the mailer; this function never returns one.
func (s *Service) sendWelcomeAsync(email, name string) {
	if s.mailer == nil || email == "" {
		return
	}
	go func() {
		// Fresh context: the request's ctx is gone by the time we run.
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := s.mailer.SendWelcome(ctx, email, name); err != nil {
			slog.Warn("welcome email failed", "to", email, "err", err)
		}
	}()
}

func NewService(db *pgxpool.Pool, rdb *redis.Client, jwt *JWTManager, oauth *OAuthClient, google *GoogleOAuthClient, proEmailsCSV string) *Service {
	pro := map[string]struct{}{}
	for _, e := range strings.Split(proEmailsCSV, ",") {
		e = strings.TrimSpace(strings.ToLower(e))
		if e != "" {
			pro[e] = struct{}{}
		}
	}
	return &Service{db: db, rdb: rdb, jwt: jwt, oauth: oauth, google: google, proEmails: pro}
}

// isProEmail returns true if the email matches the PRO_EMAILS allowlist.
// Case-insensitive; empty list returns false.
func (s *Service) isProEmail(email string) bool {
	if email == "" {
		return false
	}
	_, ok := s.proEmails[strings.ToLower(email)]
	return ok
}

type TokenPair struct {
	AccessToken  string
	RefreshToken string
	User         User
}

func (s *Service) GitHubLogin(ctx context.Context, code string) (*TokenPair, error) {
	accessToken, err := s.oauth.ExchangeCode(ctx, code)
	if err != nil {
		return nil, fmt.Errorf("exchange github code: %w", err)
	}

	ghUser, err := s.oauth.GetUser(ctx, accessToken)
	if err != nil {
		return nil, fmt.Errorf("get github user: %w", err)
	}

	githubID := fmt.Sprintf("%d", ghUser.ID)

	// Upsert user
	var u User
	err = s.db.QueryRow(ctx, `
		INSERT INTO users (username, email, github_id, avatar_url)
		VALUES ($1, $2, $3, $4)
		ON CONFLICT (github_id) DO UPDATE SET
			username   = EXCLUDED.username,
			avatar_url = EXCLUDED.avatar_url,
			updated_at = NOW()
		RETURNING id, username, avatar_url, tier
	`, ghUser.Login, ghUser.Email, githubID, ghUser.AvatarURL).
		Scan(&u.ID, &u.Username, &u.AvatarURL, &u.Tier)
	if err != nil {
		return nil, fmt.Errorf("upsert user: %w", err)
	}

	return s.issueTokens(ctx, u)
}

// GitHubTokenLogin accepts a GitHub access_token (already exchanged by the client)
// and issues a backend RS256 JWT + refresh token. Used by NextAuth server-side flow.
func (s *Service) GitHubTokenLogin(ctx context.Context, githubToken string) (*TokenPair, error) {
	ghUser, err := s.oauth.GetUser(ctx, githubToken)
	if err != nil {
		return nil, fmt.Errorf("get github user: %w", err)
	}

	githubID := fmt.Sprintf("%d", ghUser.ID)

	var u User
	var isNew bool
	err = s.db.QueryRow(ctx, `
		INSERT INTO users (username, email, github_id, avatar_url)
		VALUES ($1, $2, $3, $4)
		ON CONFLICT (github_id) DO UPDATE SET
			username   = EXCLUDED.username,
			avatar_url = EXCLUDED.avatar_url,
			updated_at = NOW()
		RETURNING id, username, avatar_url, tier, (xmax = 0) AS is_new
	`, ghUser.Login, ghUser.Email, githubID, ghUser.AvatarURL).
		Scan(&u.ID, &u.Username, &u.AvatarURL, &u.Tier, &isNew)
	if err != nil {
		return nil, fmt.Errorf("upsert user: %w", err)
	}
	if isNew {
		// xmax = 0 → the RETURNING row came from the INSERT path. Send the
		// welcome email asynchronously so signup latency stays Anthropic-free.
		s.sendWelcomeAsync(ghUser.Email, ghUser.Login)
	}

	// Auto-pro upgrade for allowlisted emails (mirrors GoogleTokenLogin).
	if s.isProEmail(ghUser.Email) && u.Tier != "pro" {
		if _, err := s.db.Exec(ctx, `UPDATE users SET tier='pro'::user_tier WHERE id=$1`, u.ID); err == nil {
			u.Tier = "pro"
		}
	}

	return s.issueTokens(ctx, u)
}

// GoogleTokenLogin accepts a Google access_token (already exchanged by the
// client / NextAuth) and issues a backend RS256 JWT + refresh token.
//
// Account linking: if a user with the same email already exists from GitHub
// signup, we link the Google identity to the existing row instead of creating
// a duplicate. This is the right UX — one human, one AgentCode account, even
// if they sign in with different providers on different visits. Linking is
// keyed by VERIFIED email (Google's email_verified flag must be true,
// enforced in GetUser).
func (s *Service) GoogleTokenLogin(ctx context.Context, googleToken string) (*TokenPair, error) {
	gUser, err := s.google.GetUser(ctx, googleToken)
	if err != nil {
		return nil, fmt.Errorf("get google user: %w", err)
	}

	// Use Google's `sub` claim as the stable identifier — never the email,
	// since users can change email on their Google account but sub is permanent.
	googleID := gUser.Sub

	// Username derivation: Google doesn't have handles like GitHub's "login".
	// Use given_name (or fall back to email-prefix) and rely on the username
	// uniqueness conflict path below to append a discriminator if it's taken.
	username := strings.ToLower(gUser.GivenName)
	if username == "" {
		username = strings.Split(gUser.Email, "@")[0]
	}
	// Sanitise: allow [a-z0-9_-], strip everything else.
	username = sanitiseUsername(username)
	if username == "" {
		username = "user"
	}

	// Account linking: prefer matching by existing google_id, then by email
	// (link to existing GitHub-only row), else INSERT.
	var u User
	var source string // 'existing' | 'linked' | 'new' — drives welcome-email gating
	err = s.db.QueryRow(ctx, `
		WITH attempt AS (
			-- 1. Existing Google account: update profile fields, no insert
			UPDATE users SET
				email      = COALESCE(NULLIF($2, ''), email),
				avatar_url = $4,
				updated_at = NOW()
			WHERE google_id = $3
			RETURNING id, username, avatar_url, tier
		),
		linked AS (
			-- 2. Existing GitHub user with same verified email: link Google identity
			UPDATE users SET
				google_id  = $3,
				avatar_url = COALESCE(avatar_url, $4),
				updated_at = NOW()
			WHERE NOT EXISTS (SELECT 1 FROM attempt)
			  AND $2 <> ''
			  AND email = $2
			  AND google_id IS NULL
			RETURNING id, username, avatar_url, tier
		),
		inserted AS (
			-- 3. New user
			INSERT INTO users (username, email, google_id, avatar_url)
			SELECT $1, NULLIF($2, ''), $3, $4
			WHERE NOT EXISTS (SELECT 1 FROM attempt)
			  AND NOT EXISTS (SELECT 1 FROM linked)
			RETURNING id, username, avatar_url, tier
		)
		SELECT id, username, avatar_url, tier, 'existing' FROM attempt
		UNION ALL SELECT id, username, avatar_url, tier, 'linked'   FROM linked
		UNION ALL SELECT id, username, avatar_url, tier, 'new'      FROM inserted
		LIMIT 1
	`, username, gUser.Email, googleID, gUser.Picture).
		Scan(&u.ID, &u.Username, &u.AvatarURL, &u.Tier, &source)
	if err == nil && source == "new" {
		// Only fresh INSERTs trigger the welcome — re-linking a GitHub account
		// or signing in to an existing Google identity should be silent.
		s.sendWelcomeAsync(gUser.Email, username)
	}

	// Username collision: if INSERT failed because the chosen username is
	// already taken (rare for derived names, but possible), retry with a
	// short discriminator. We don't loop — if the first retry collides too,
	// surface the error to the user.
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "users_username_key" {
			retryName := fmt.Sprintf("%s-%s", username, googleID[:6])
			err = s.db.QueryRow(ctx, `
				INSERT INTO users (username, email, google_id, avatar_url)
				VALUES ($1, NULLIF($2, ''), $3, $4)
				RETURNING id, username, avatar_url, tier
			`, retryName, gUser.Email, googleID, gUser.Picture).
				Scan(&u.ID, &u.Username, &u.AvatarURL, &u.Tier)
		}
		if err != nil {
			return nil, fmt.Errorf("upsert google user: %w", err)
		}
	}

	// Auto-pro upgrade for allowlisted emails. Runs AFTER the upsert so a
	// free user signing in with their allowed Google email gets pro on the
	// next request without needing manual SQL.
	if s.isProEmail(gUser.Email) && u.Tier != "pro" {
		if _, err := s.db.Exec(ctx, `UPDATE users SET tier='pro'::user_tier WHERE id=$1`, u.ID); err == nil {
			u.Tier = "pro"
		}
	}

	return s.issueTokens(ctx, u)
}

// sanitiseUsername keeps lowercase letters, digits, hyphen, underscore.
func sanitiseUsername(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '_', r == '-':
			b.WriteRune(r)
		case r == ' ' || r == '.':
			b.WriteByte('-')
		}
	}
	return strings.Trim(b.String(), "-_")
}

// refreshGraceTTL is the reuse window for a just-rotated refresh token.
//
// Strict single-use rotation (the previous GETDEL) caused random logouts in
// production: NextAuth's jwt callback runs concurrently across browser tabs
// and server renders, so two refreshes race holding the SAME old token — the
// loser got "invalid refresh token" and that tab's session died. The fix is
// the industry-standard "reuse interval" (Auth0 ships the same default):
// after the first use, the old token stays valid for a short grace window so
// every concurrent racer succeeds (each minting its own fresh session pair),
// then it expires for good. A stolen token replayed outside the window still
// fails exactly as before.
const refreshGraceTTL = 60 * time.Second

func (s *Service) Refresh(ctx context.Context, rawToken string) (*TokenPair, error) {
	hashed := HashRefreshToken(rawToken)
	key := "session:" + hashed

	userID, err := s.rdb.Get(ctx, key).Result()
	if err != nil {
		return nil, fmt.Errorf("invalid refresh token")
	}

	// Shorten the old token's life to the grace window instead of deleting it.
	// ExpireLT applies the new TTL only if it is LESS than the current one:
	//   - first refresh: ~7d remaining → clamped to 60s ✓
	//   - racer inside the window: 40s remaining → 60s NOT applied ✓
	// The second property matters — a plain EXPIRE would reset the clock on
	// every replay, making a stolen token immortal under continuous use.
	if expErr := s.rdb.ExpireLT(ctx, key, refreshGraceTTL).Err(); expErr != nil {
		// Couldn't arm the grace window — fall back to strict single-use
		// (the original semantics) rather than leaving a 7-day-lived token
		// that was supposed to be consumed.
		if delErr := s.rdb.Del(ctx, key).Err(); delErr != nil {
			return nil, fmt.Errorf("rotate refresh token: %w", delErr)
		}
	}

	var u User
	err = s.db.QueryRow(ctx, `
		SELECT id, username, COALESCE(avatar_url, ''), tier FROM users WHERE id = $1
	`, userID).Scan(&u.ID, &u.Username, &u.AvatarURL, &u.Tier)
	if err != nil {
		// The token was valid (we just deleted it) but the user row is gone.
		// This should never happen in normal operation; log so it's visible.
		return nil, fmt.Errorf("user not found: %w", err)
	}

	return s.issueTokens(ctx, u)
}

// DevUpsert ensures a dev-login user exists in the users table.
// Only called in development mode. Returns the user id to embed in the JWT
// (the deterministic id for new rows, or the existing row id if the username
// already belongs to a prior dev row).
func (s *Service) DevUpsert(ctx context.Context, id, username, tier string) (canonicalID string, err error) {
	_, err = s.db.Exec(ctx, `
		INSERT INTO users (id, username, email, github_id, avatar_url, tier)
		VALUES ($1, $2, $3, $4, $5, $6::user_tier)
		ON CONFLICT (id) DO UPDATE SET
			username   = EXCLUDED.username,
			email      = EXCLUDED.email,
			github_id  = EXCLUDED.github_id,
			avatar_url = EXCLUDED.avatar_url,
			tier       = EXCLUDED.tier,
			updated_at = NOW()
	`,
		id,
		username,
		username+"@dev.local",
		"dev-"+id,
		"https://avatars.githubusercontent.com/u/583231",
		tier,
	)
	if err == nil {
		return id, nil
	}

	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "users_username_key" {
		return s.devMergeOrRejectUsername(ctx, username, tier)
	}
	return "", err
}

// devMergeOrRejectUsername handles insert failure when another row already owns this username.
// If that row is a dev-synthetic user (github_id prefix dev-), reuse its id and refresh tier.
// Otherwise a real GitHub (etc.) account owns the name — dev login cannot steal it.
func (s *Service) devMergeOrRejectUsername(ctx context.Context, username, tier string) (string, error) {
	var existingID, ghID string
	err := s.db.QueryRow(ctx, `
		SELECT id, github_id FROM users WHERE username = $1
	`, username).Scan(&existingID, &ghID)
	if err != nil {
		return "", fmt.Errorf("dev login username conflict lookup: %w", err)
	}
	if strings.HasPrefix(ghID, "dev-") {
		_, err = s.db.Exec(ctx, `
			UPDATE users SET tier = $1::user_tier, updated_at = NOW() WHERE id = $2
		`, tier, existingID)
		if err != nil {
			return "", err
		}
		return existingID, nil
	}
	return "", ErrDevLoginUsernameTaken
}

func (s *Service) Logout(ctx context.Context, rawToken string) error {
	hashed := HashRefreshToken(rawToken)
	return s.rdb.Del(ctx, "session:"+hashed).Err()
}

func (s *Service) issueTokens(ctx context.Context, u User) (*TokenPair, error) {
	jwtToken, err := s.jwt.Sign(u.ID, u.Username, u.Tier)
	if err != nil {
		return nil, fmt.Errorf("sign jwt: %w", err)
	}

	rawRefresh, hashedRefresh, err := GenerateRefreshToken()
	if err != nil {
		return nil, fmt.Errorf("generate refresh token: %w", err)
	}

	if err := s.rdb.Set(ctx, "session:"+hashedRefresh, u.ID, refreshTokenTTL).Err(); err != nil {
		return nil, fmt.Errorf("store refresh token: %w", err)
	}

	return &TokenPair{
		AccessToken:  jwtToken,
		RefreshToken: rawRefresh,
		User:         u,
	}, nil
}
