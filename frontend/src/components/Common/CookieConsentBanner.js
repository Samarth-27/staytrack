import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { initAnalytics } from '../../utils/analytics';

const CONSENT_KEY = 'staytrack_cookie_consent';

function CookieConsentBanner() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem(CONSENT_KEY);
    if (saved === 'accepted') {
      initAnalytics();
      setVisible(false);
    } else if (saved === 'essential') {
      setVisible(false);
    } else {
      setVisible(true);
    }
  }, []);

  const handleChoice = (choice) => {
    localStorage.setItem(CONSENT_KEY, choice);
    if (choice === 'accepted') {
      initAnalytics();
    }
    setVisible(false);
  };

  if (!visible) return null;

  return (
    <aside className="cookie-banner" role="dialog" aria-label="Cookie consent notice">
      <div className="cookie-banner-inner">
        <p className="cookie-banner-text">
          StayTrack uses essential session storage for secure authentication and optional Google Analytics cookies to improve portal speed and reliability. Read our{' '}
          <Link to="/privacy-policy">Privacy Policy</Link> &amp; <Link to="/terms">Terms</Link>.
        </p>
        <div className="cookie-banner-actions">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => handleChoice('essential')}
          >
            Essential Only
          </button>
          <button
            type="button"
            className="btn-cta-primary"
            onClick={() => handleChoice('accepted')}
          >
            Accept Analytics
          </button>
        </div>
      </div>
    </aside>
  );
}

export default CookieConsentBanner;
