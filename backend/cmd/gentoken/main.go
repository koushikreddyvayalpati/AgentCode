//go:build ignore

package main

import (
	"fmt"
	"os"

	"github.com/agentcode/backend/internal/auth"
	"github.com/joho/godotenv"
)

func main() {
	godotenv.Load()
	mgr, err := auth.NewJWTManager(os.Getenv("JWT_PRIVATE_KEY"), os.Getenv("JWT_PUBLIC_KEY"))
	if err != nil {
		fmt.Fprintf(os.Stderr, "jwt manager: %v\n", err)
		os.Exit(1)
	}
	userID := "00000000-0000-0000-0000-000000000001"
	username := "testuser"
	tier := "free"
	if len(os.Args) > 1 {
		tier = os.Args[1]
	}
	token, err := mgr.Sign(userID, username, tier)
	if err != nil {
		fmt.Fprintf(os.Stderr, "sign: %v\n", err)
		os.Exit(1)
	}
	fmt.Println(token)
}
