package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"qchain/internal/auth"
)

func extractBearerToken(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(h) > 7 && strings.EqualFold(h[:7], "Bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return ""
}

func (s *Server) currentUser(r *http.Request) (*auth.User, string, error) {
	if s.auth == nil {
		return nil, "", auth.ErrUnauthorized
	}
	tok := extractBearerToken(r)
	if tok == "" {
		return nil, "", auth.ErrUnauthorized
	}
	return s.auth.Authenticate(tok)
}

func (s *Server) handleAuthRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req auth.RegisterInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	res, err := s.auth.Register(req)
	if err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, auth.ErrEmailExists) || errors.Is(err, auth.ErrPhoneExists) {
			code = http.StatusConflict
		}
		writeError(w, code, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, res)
}

func (s *Server) handleAuthLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Identifier string `json:"identifier"`
		Email      string `json:"email"`
		Phone      string `json:"phone"`
		Password   string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	ident := strings.TrimSpace(req.Identifier)
	if ident == "" {
		ident = strings.TrimSpace(req.Email)
	}
	if ident == "" {
		ident = strings.TrimSpace(req.Phone)
	}
	res, err := s.auth.Login(ident, req.Password)
	if err != nil {
		code := http.StatusUnauthorized
		errCode := "INVALID_CREDENTIALS"
		if errors.Is(err, auth.ErrRateLimited) {
			code = http.StatusTooManyRequests
			errCode = "RATE_LIMITED"
		} else if errors.Is(err, auth.ErrAccountNotFound) {
			errCode = "ACCOUNT_NOT_FOUND"
		}
		writeJSON(w, code, map[string]any{"error": err.Error(), "code": errCode})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleAuthLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	tok := extractBearerToken(r)
	if tok != "" {
		_ = s.auth.Logout(tok)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "signed out"})
}

func (s *Server) handleAuthVerify(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Identifier string `json:"identifier"`
		Code       string `json:"code"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	uid := ""
	if u, _, err := s.currentUser(r); err == nil {
		uid = u.ID
	}
	pub, err := s.auth.VerifyCode(uid, req.Identifier, req.Code)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"user":    pub,
		"message": "Email & phone verified successfully",
	})
}

func (s *Server) handleAuthResendCode(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Identifier string `json:"identifier"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req)
	uid := ""
	if u, _, err := s.currentUser(r); err == nil {
		uid = u.ID
	}
	sent, devCode, note, err := s.auth.ResendCode(uid, req.Identifier)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	resp := map[string]any{
		"ok":               true,
		"smtpConfigured":   sent,
		"verificationNote": note,
	}
	if devCode != "" {
		resp["devVerificationCode"] = devCode
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	u, _, err := s.currentUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	kyc, _ := s.auth.GetKYCStatus(u.ID)
	writeJSON(w, http.StatusOK, map[string]any{
		"user": u.Public(),
		"kyc":  kyc,
	})
}

func (s *Server) handleAuthProfile(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut && r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "PUT required")
		return
	}
	u, _, err := s.currentUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	var req auth.ProfileUpdateInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	pub, err := s.auth.UpdateProfile(u.ID, req)
	if err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, auth.ErrPhoneExists) {
			code = http.StatusConflict
		}
		writeError(w, code, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "user": pub})
}

func (s *Server) handleAuthChangePassword(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	u, _, err := s.currentUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	var req struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if err := s.auth.ChangePassword(u.ID, req.CurrentPassword, req.NewPassword); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "Password updated"})
}

func (s *Server) handleAuthExportKey(w http.ResponseWriter, r *http.Request) {
	writeError(w, http.StatusGone, "Non-custodial wallet: your private key is stored only on your device and never on the server. Export it locally from your device wallet.")
}

func (s *Server) handleKYCSubmit(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	u, _, err := s.currentUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	var req auth.KYCSubmitInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 10<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body or payload exceeds 10MB")
		return
	}
	view, err := s.auth.SubmitKYC(u.ID, req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"kyc":     view,
		"message": "KYC submitted and queued for review",
	})
}

func (s *Server) handleKYCStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	u, _, err := s.currentUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	view, err := s.auth.GetKYCStatus(u.ID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleAdminKYCList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "GET required")
		return
	}
	if !s.auth.VerifyAdminKey(strings.TrimSpace(r.Header.Get("X-Admin-Key"))) {
		writeError(w, http.StatusForbidden, "invalid or missing X-Admin-Key")
		return
	}
	status := r.URL.Query().Get("status")
	items := s.auth.ListKYCsAdmin(status)
	writeJSON(w, http.StatusOK, map[string]any{
		"count":       len(items),
		"submissions": items,
	})
}

func (s *Server) handleAdminKYCReview(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !s.auth.VerifyAdminKey(strings.TrimSpace(r.Header.Get("X-Admin-Key"))) {
		writeError(w, http.StatusForbidden, "invalid or missing X-Admin-Key")
		return
	}
	var req struct {
		UserID string `json:"userId"`
		Action string `json:"action"`
		Reason string `json:"reason"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	rec, err := s.auth.ReviewKYCAdmin(req.UserID, req.Action, req.Reason)
	if err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, auth.ErrKYCNotFound) {
			code = http.StatusNotFound
		}
		writeError(w, code, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"submission": rec,
	})
}

func (s *Server) handleAuthResetPassword(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Identifier    string `json:"identifier"`
		PrivateKeyHex string `json:"privateKeyHex"`
		NewPassword   string `json:"newPassword"`
		PublicKeyHex  string `json:"publicKeyHex"`
		Timestamp     int64  `json:"timestamp"`
		ActionNonce   string `json:"actionNonce"`
		SignatureHex  string `json:"signatureHex"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if strings.TrimSpace(req.PrivateKeyHex) != "" {
		writeError(w, http.StatusBadRequest, auth.ErrNonCustodial.Error())
		return
	}
	res, err := s.auth.ResetPassword(req.Identifier, req.NewPassword, req.PublicKeyHex, req.Timestamp, req.ActionNonce, req.SignatureHex)
	if err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, auth.ErrAccountNotFound) {
			code = http.StatusNotFound
		}
		writeError(w, code, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleAuthDeleteAccount(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodDelete {
		writeError(w, http.StatusMethodNotAllowed, "POST or DELETE required")
		return
	}
	u, _, err := s.currentUser(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	var req struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if err := s.auth.DeleteAccount(u.ID, req.Password); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "Account profile and active sessions deleted",
	})
}
