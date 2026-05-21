package auth

import "errors"

// ErrDevLoginUsernameTaken is returned when dev-login's username matches a real
// (non–dev-synthetic) user row — inserting a second id would violate users_username_key.
var ErrDevLoginUsernameTaken = errors.New("dev login: username already taken by a registered account")
