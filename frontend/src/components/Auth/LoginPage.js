import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/config';
import { trackEvent } from '../../utils/analytics';
import PublicLayout from '../Common/PublicLayout';
import SeoHead from '../Common/SeoHead';

/**
 * LOGIN PAGE COMPONENT
 * Includes server-verified visual CAPTCHA protection against brute-force bots.
 */
function LoginPage({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaSvg, setCaptchaSvg] = useState('');
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const loadCaptcha = useCallback(async () => {
    try {
      const res = await api.get('/auth/captcha');
      setCaptchaToken(res.data?.captchaToken || '');
      setCaptchaSvg(res.data?.svgDataUri || '');
      setCaptchaAnswer('');
    } catch (_) {
      setCaptchaSvg('');
    }
  }, []);

  useEffect(() => {
    loadCaptcha();
  }, [loadCaptcha]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const response = await api.post('/auth/login', {
        username: username.trim(),
        password,
        captchaToken,
        captchaAnswer: captchaAnswer.trim()
      });

      const token = response.data.token || response.data.data?.token;
      let user = response.data.user || response.data.data;

      if (!token || !user) {
        throw new Error('Invalid response format from server');
      }

      if (user.role) {
        user = { ...user, role: user.role.toLowerCase() };
      }

      localStorage.setItem('token', token);
      localStorage.setItem('user', JSON.stringify(user));
      trackEvent('portal_login', { role: user.role });
      onLogin(user);
    } catch (err) {
      loadCaptcha();
      if (!err.response) {
        setError('Cannot connect to backend server. Please ensure backend is running and REACT_APP_API_URL is configured.');
      } else {
        setError(err.response.data?.message || 'Login failed. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const isDevelopment = process.env.NODE_ENV !== 'production';

  return (
    <PublicLayout>
      <SeoHead
        title="StayTrack Hostel Portal | Sanmati Bhavan Login"
        description="Sign in to Sanmati Bhavan Hostel StayTrack portal for room allocations, monthly mess & rent receipts, maintenance tickets, and service polls."
        path="/"
      />

      <div className="login-container public-login-wrap">
        <div className="login-card">
          <h1>🏢 StayTrack</h1>
          <h2>Sanmati Bhavan Hostel Portal</h2>

          <form onSubmit={handleSubmit}>
            <div className="form-group">
              <label htmlFor="login-username">Username</label>
              <input
                id="login-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter your username"
                autoComplete="username"
                required
                disabled={loading}
              />
            </div>

            <div className="form-group">
              <label htmlFor="login-password">Password</label>
              <input
                id="login-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                autoComplete="current-password"
                required
                disabled={loading}
              />
            </div>

            <div className="form-group">
              <label htmlFor="login-captcha">Security Verification (CAPTCHA)</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                {captchaSvg ? (
                  <img
                    src={captchaSvg}
                    alt="Visual arithmetic security CAPTCHA challenge for login verification"
                    style={{ height: '42px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f1f5f9' }}
                  />
                ) : (
                  <span style={{ fontSize: '12px', color: '#cbd5e1' }}>Loading security challenge...</span>
                )}
                <button
                  type="button"
                  onClick={loadCaptcha}
                  disabled={loading}
                  style={{ padding: '8px 10px', fontSize: '12px', borderRadius: '6px', border: '1px solid #cbd5e1', cursor: 'pointer', background: '#f8fafc', color: '#111' }}
                  title="Refresh CAPTCHA"
                >
                  ↻ Refresh
                </button>
              </div>
              <input
                id="login-captcha"
                type="text"
                inputMode="numeric"
                value={captchaAnswer}
                onChange={(e) => setCaptchaAnswer(e.target.value)}
                placeholder="Solve the math challenge above"
                required
                disabled={loading}
              />
            </div>

            {error && <div className="error-message">❌ {error}</div>}

            <button type="submit" disabled={loading} className="login-btn btn-cta-primary">
              {loading ? '🔄 Signing in...' : 'Sign In to Hostel Portal'}
            </button>
          </form>

          <div className="login-quick-links">
            <Link to="/faq">Hostel FAQs &amp; Reviews</Link>
            <span>&bull;</span>
            <Link to="/contact">Admission Inquiry</Link>
            <span>&bull;</span>
            <Link to="/privacy-policy">Privacy</Link>
            <span>&bull;</span>
            <Link to="/terms">Terms</Link>
          </div>

          {isDevelopment && (
            <div className="demo-credentials">
              <strong>📝 Development Credentials:</strong>
              <p><strong>Owner:</strong> owner / owner@123</p>
              <p><strong>Warden:</strong> warden / warden@123</p>
              <p style={{ marginTop: '10px', fontSize: '11px', fontStyle: 'italic' }}>
                💡 Hidden automatically in production builds
              </p>
            </div>
          )}
        </div>
      </div>
    </PublicLayout>
  );
}

export default LoginPage;
