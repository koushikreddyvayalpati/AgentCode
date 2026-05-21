package billing

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"

	"github.com/agentcode/backend/internal/auth"
	"github.com/agentcode/backend/pkg/config"
	"github.com/agentcode/backend/pkg/respond"
	"github.com/stripe/stripe-go/v76"
	"github.com/stripe/stripe-go/v76/billingportal/session"
	checksession "github.com/stripe/stripe-go/v76/checkout/session"
	stripewebhook "github.com/stripe/stripe-go/v76/webhook"
)

type Handler struct {
	cfg *config.Config
	svc *Service
}

func NewHandler(cfg *config.Config, svc *Service) *Handler {
	return &Handler{cfg: cfg, svc: svc}
}

type checkoutRequest struct {
	Plan string `json:"plan"` // "monthly" | "annual"
}

func (h *Handler) Checkout(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())

	var req checkoutRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		respond.Error(w, http.StatusBadRequest, "invalid request body")
		return
	}

	priceID := h.cfg.StripeProMonthlyPriceID
	if req.Plan == "annual" {
		priceID = h.cfg.StripeProAnnualPriceID
	}

	params := &stripe.CheckoutSessionParams{
		Mode: stripe.String(string(stripe.CheckoutSessionModeSubscription)),
		LineItems: []*stripe.CheckoutSessionLineItemParams{
			{
				Price:    stripe.String(priceID),
				Quantity: stripe.Int64(1),
			},
		},
		SuccessURL: stripe.String(h.cfg.FrontendURL + "/dashboard?upgraded=true"),
		CancelURL:  stripe.String(h.cfg.FrontendURL + "/pricing"),
		Metadata: map[string]string{
			"user_id": claims.UserID,
		},
	}

	sess, err := checksession.New(params)
	if err != nil {
		slog.Error("stripe checkout failed", "err", err, "user_id", claims.UserID)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, map[string]string{"url": sess.URL})
}

func (h *Handler) Portal(w http.ResponseWriter, r *http.Request) {
	claims := auth.ClaimsFromCtx(r.Context())

	customerID, err := h.svc.GetStripeCustomerID(r.Context(), claims.UserID)
	if err != nil {
		slog.Error("get stripe customer failed", "err", err, "user_id", claims.UserID)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	params := &stripe.BillingPortalSessionParams{
		Customer:  stripe.String(customerID),
		ReturnURL: stripe.String(h.cfg.FrontendURL + "/dashboard"),
	}

	sess, err := session.New(params)
	if err != nil {
		slog.Error("stripe portal failed", "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	respond.JSON(w, http.StatusOK, map[string]string{"url": sess.URL})
}

func (h *Handler) Webhook(w http.ResponseWriter, r *http.Request) {
	const maxBodyBytes = 65536
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)

	payload, err := io.ReadAll(r.Body)
	if err != nil {
		respond.Error(w, http.StatusBadRequest, "read body failed")
		return
	}

	sig := r.Header.Get("Stripe-Signature")
	event, err := stripewebhook.ConstructEvent(payload, sig, h.cfg.StripeWebhookSecret)
	if err != nil {
		slog.Warn("stripe webhook signature invalid", "err", err)
		respond.Error(w, http.StatusBadRequest, "invalid signature")
		return
	}

	if err := h.svc.HandleEvent(r.Context(), event); err != nil {
		slog.Error("stripe event handling failed", "type", event.Type, "err", err)
		respond.Error(w, http.StatusInternalServerError, "internal error")
		return
	}

	w.WriteHeader(http.StatusOK)
}
