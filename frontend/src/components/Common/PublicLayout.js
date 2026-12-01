import React from 'react';
import { Link, useLocation } from 'react-router-dom';

function PublicLayout({ children }) {
  const location = useLocation();
  const isActive = (path) => (location.pathname === path ? 'public-nav-link active' : 'public-nav-link');

  return (
    <div className="public-shell">
      <header className="public-navbar">
        <div className="public-navbar-inner">
          <Link to="/" className="public-brand">
            <img
              src="/og-preview.png"
              alt="StayTrack Sanmati Bhavan Hostel Portal emblem"
              className="public-brand-thumb"
              width="36"
              height="20"
            />
            <span>StayTrack &bull; Sanmati Bhavan</span>
          </Link>
          <nav className="public-nav" aria-label="Primary navigation">
            <Link to="/" className={isActive('/')}>Portal Login</Link>
            <Link to="/faq" className={isActive('/faq')}>FAQ &amp; Reviews</Link>
            <Link to="/contact" className={isActive('/contact')}>Contact</Link>
            <Link to="/privacy-policy" className={isActive('/privacy-policy')}>Privacy</Link>
            <Link to="/terms" className={isActive('/terms')}>Terms</Link>
          </nav>
        </div>
      </header>

      <main className="public-main">{children}</main>

      <footer className="public-footer">
        <div className="public-footer-inner">
          <div>
            <strong>Sanmati Bhavan Hostel &bull; StayTrack</strong>
            <p className="public-footer-sub">
              39 Double-Occupancy Rooms (101–118 &amp; 201–221) &bull; Transparent Mess, Rent &amp; Maintenance Portal
            </p>
          </div>
          <nav className="public-footer-links" aria-label="Footer navigation">
            <Link to="/">Resident Portal</Link>
            <Link to="/faq">Hostel FAQs &amp; Testimonials</Link>
            <Link to="/contact">Admission &amp; Support</Link>
            <Link to="/privacy-policy">Privacy Policy</Link>
            <Link to="/terms">Terms &amp; Conditions</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

export default PublicLayout;
