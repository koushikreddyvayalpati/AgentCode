package billing

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/stripe/stripe-go/v76"
)

type Service struct {
	db *pgxpool.Pool
}

func NewService(db *pgxpool.Pool) *Service {
	return &Service{db: db}
}

func (s *Service) GetStripeCustomerID(ctx context.Context, userID string) (string, error) {
	var customerID string
	err := s.db.QueryRow(ctx, `
		SELECT stripe_customer_id FROM subscriptions WHERE user_id = $1
	`, userID).Scan(&customerID)
	if err != nil {
		return "", fmt.Errorf("get stripe customer: %w", err)
	}
	return customerID, nil
}

func (s *Service) HandleEvent(ctx context.Context, event stripe.Event) error {
	switch event.Type {
	case "customer.subscription.created", "customer.subscription.updated":
		return s.handleSubscriptionChange(ctx, event)
	case "customer.subscription.deleted":
		return s.handleSubscriptionDeleted(ctx, event)
	default:
		slog.Info("unhandled stripe event", "type", event.Type)
	}
	return nil
}

type stripeSubscription struct {
	ID         string `json:"id"`
	CustomerID string `json:"customer"`
	Status     string `json:"status"`
	Items      struct {
		Data []struct {
			Price struct {
				ID string `json:"id"`
			} `json:"price"`
		} `json:"data"`
	} `json:"items"`
	CurrentPeriodStart int64 `json:"current_period_start"`
	CurrentPeriodEnd   int64 `json:"current_period_end"`
	CancelAtPeriodEnd  bool  `json:"cancel_at_period_end"`
	Metadata           map[string]string `json:"metadata"`
}

func (s *Service) handleSubscriptionChange(ctx context.Context, event stripe.Event) error {
	var sub stripeSubscription
	if err := json.Unmarshal(event.Data.Raw, &sub); err != nil {
		return fmt.Errorf("unmarshal subscription: %w", err)
	}

	tier := "pro"
	status := mapStatus(sub.Status)

	_, err := s.db.Exec(ctx, `
		INSERT INTO subscriptions (user_id, stripe_customer_id, stripe_sub_id, tier, status, current_period_start, current_period_end, cancel_at_period_end)
		SELECT u.id, $2, $3, $4::user_tier, $5::sub_status,
		       TO_TIMESTAMP($6), TO_TIMESTAMP($7), $8
		FROM users u
		WHERE u.id = $1 OR (SELECT id FROM users WHERE github_id = (SELECT metadata->>'user_id' FROM subscriptions WHERE stripe_customer_id = $2 LIMIT 1)) = u.id
		ON CONFLICT (stripe_customer_id) DO UPDATE SET
			stripe_sub_id          = EXCLUDED.stripe_sub_id,
			tier                   = EXCLUDED.tier,
			status                 = EXCLUDED.status,
			current_period_start   = EXCLUDED.current_period_start,
			current_period_end     = EXCLUDED.current_period_end,
			cancel_at_period_end   = EXCLUDED.cancel_at_period_end,
			updated_at             = NOW()
	`, sub.Metadata["user_id"], sub.CustomerID, sub.ID, tier, status,
		sub.CurrentPeriodStart, sub.CurrentPeriodEnd, sub.CancelAtPeriodEnd)
	if err != nil {
		return fmt.Errorf("upsert subscription: %w", err)
	}

	slog.Info("subscription updated", "customer", sub.CustomerID, "status", status, "tier", tier)
	return nil
}

func (s *Service) handleSubscriptionDeleted(ctx context.Context, event stripe.Event) error {
	var sub stripeSubscription
	if err := json.Unmarshal(event.Data.Raw, &sub); err != nil {
		return fmt.Errorf("unmarshal subscription: %w", err)
	}

	_, err := s.db.Exec(ctx, `
		UPDATE subscriptions SET status = 'canceled', tier = 'free', updated_at = NOW()
		WHERE stripe_customer_id = $1
	`, sub.CustomerID)
	if err != nil {
		return fmt.Errorf("cancel subscription: %w", err)
	}

	slog.Info("subscription canceled", "customer", sub.CustomerID)
	return nil
}

func mapStatus(stripeStatus string) string {
	switch stripeStatus {
	case "active":
		return "active"
	case "canceled":
		return "canceled"
	case "past_due":
		return "past_due"
	case "trialing":
		return "trialing"
	default:
		return "canceled"
	}
}
