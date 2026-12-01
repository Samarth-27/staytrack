import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import api from '../../api/config';
import { trackEvent } from '../../utils/analytics';
import PublicLayout from '../Common/PublicLayout';
import SeoHead from '../Common/SeoHead';

const TURNSTILE_SITE_KEY = process.env.REACT_APP_TURNSTILE_SITE_KEY || '';

function ContactPage() {
  const navigate = useNavigate();
  const turnstileRef = useRef(null);
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    inquiryType: 'room_admission',
    message: ''
  });
  const [turnstileToken, setTurnstileToken] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaSvg, setCaptchaSvg] = useState('');
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const loadFallbackCaptcha = useCallback(async () => {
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
    if (!TURNSTILE_SITE_KEY) {
      loadFallbackCaptcha();
      return;
    }

    const renderWidget = () => {
      if (window.turnstile && turnstileRef.current) {
        turnstileRef.current.innerHTML = '';
        window.turnstile.render(turnstileRef.current, {
          sitekey: TURNSTILE_SITE_KEY,
          theme: 'dark',
          callback: (token) => setTurnstileToken(token),
          'expired-callback': () => setTurnstileToken('')
        });
      }
    };

    if (window.turnstile) {
      renderWidget();
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = renderWidget;
    document.head.appendChild(script);
  }, [loadFallbackCaptcha]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError('Please complete the Cloudflare security check before submitting.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.post('/public/contact', {
        ...form,
        turnstileToken: TURNSTILE_SITE_KEY ? turnstileToken : undefined,
        captchaToken: !TURNSTILE_SITE_KEY ? captchaToken : undefined,
        captchaAnswer: !TURNSTILE_SITE_KEY ? captchaAnswer.trim() : undefined
      });

      trackEvent('contact_form_submit', { inquiry_type: form.inquiryType });
      navigate('/thank-you', {
        state: {
          name: form.name.trim(),
          referenceId: res.data?.referenceId || ''
        }
      });
    } catch (err) {
      if (!TURNSTILE_SITE_KEY) loadFallbackCaptcha();
      setError(err.response?.data?.message || 'Unable to submit inquiry. Please check your details and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PublicLayout>
      <SeoHead
        title="Hostel Admission & Inquiry Form | StayTrack"
        description="Contact Sanmati Bhavan Hostel management for room availability, parent visits, fee questions, or student support. Protected by anti-spam verification."
        path="/contact"
      />

      <div className="public-container narrow">
        <section className="public-card">
          <h1>Contact Sanmati Bhavan Hostel</h1>
          <p className="public-lead">
            Have questions about room availability, hostel admission, or parent visits? Send a message to our Warden desk.
            See our <Link to="/faq">Hostel FAQs</Link> for instant fee &amp; rule answers.
          </p>

          <form onSubmit={handleSubmit} className="public-form">
            <div className="form-group">
              <label htmlFor="contact-name">Full Name</label>
              <input
                id="contact-name"
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Enter your full name"
                required
                minLength={2}
                maxLength={80}
                disabled={submitting}
              />
            </div>

            <div className="public-grid-2">
              <div className="form-group">
                <label htmlFor="contact-email">Email Address</label>
                <input
                  id="contact-email"
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  placeholder="you@example.com"
                  required
                  maxLength={120}
                  disabled={submitting}
                />
              </div>
              <div className="form-group">
                <label htmlFor="contact-phone">Phone Number (Optional, 10 digits)</label>
                <input
                  id="contact-phone"
                  type="tel"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  placeholder="98XXXXXXXX"
                  maxLength={15}
                  disabled={submitting}
                />
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="contact-type">Inquiry Topic</label>
              <select
                id="contact-type"
                value={form.inquiryType}
                onChange={(e) => setForm({ ...form, inquiryType: e.target.value })}
                disabled={submitting}
              >
                <option value="room_admission">New Room Admission Inquiry</option>
                <option value="parent_visit">Parent Visit / Hostel Tour</option>
                <option value="fee_query">Monthly Mess &amp; Rent Fee Question</option>
                <option value="support">Resident Portal Support</option>
                <option value="other">Other</option>
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="contact-message">Message</label>
              <textarea
                id="contact-message"
                rows="4"
                value={form.message}
                onChange={(e) => setForm({ ...form, message: e.target.value })}
                placeholder="Share your course, preferred move-in month, or question..."
                required
                minLength={10}
                maxLength={1500}
                disabled={submitting}
              />
            </div>

            <div className="form-group">
              <label>Anti-Spam Protection (Cloudflare Turnstile / CAPTCHA)</label>
              {TURNSTILE_SITE_KEY ? (
                <div ref={turnstileRef} />
              ) : (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                    {captchaSvg && (
                      <img
                        src={captchaSvg}
                        alt="Visual security CAPTCHA challenge for contact form spam protection"
                        style={{ height: '42px', borderRadius: '6px', border: '1px solid #334155', background: '#f1f5f9' }}
                      />
                    )}
                    <button
                      type="button"
                      onClick={loadFallbackCaptcha}
                      className="btn-secondary"
                      disabled={submitting}
                    >
                      ↻ Refresh
                    </button>
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={captchaAnswer}
                    onChange={(e) => setCaptchaAnswer(e.target.value)}
                    placeholder="Enter challenge answer"
                    required
                    disabled={submitting}
                  />
                </>
              )}
            </div>

            {error && <div className="error-message">{error}</div>}

            <p className="public-consent-note">
              By submitting this form, you agree to our <Link to="/privacy-policy">Privacy Policy</Link> and{' '}
              <Link to="/terms">Terms &amp; Conditions</Link>.
            </p>

            <button type="submit" disabled={submitting} className="login-btn btn-cta-primary">
              {submitting ? 'Submitting Inquiry...' : 'Send Admission Inquiry'}
            </button>
          </form>
        </section>
      </div>
    </PublicLayout>
  );
}

export default ContactPage;
