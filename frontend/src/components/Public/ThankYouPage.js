import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import PublicLayout from '../Common/PublicLayout';
import SeoHead from '../Common/SeoHead';

function ThankYouPage() {
  const location = useLocation();
  const state = location.state || {};

  return (
    <PublicLayout>
      <SeoHead
        title="Inquiry Received | StayTrack Hostel Portal"
        description="Thank you for contacting Sanmati Bhavan Hostel. Your admission or support inquiry has been logged."
        path="/thank-you"
        noindex={true}
      />

      <div className="public-container narrow">
        <section className="public-card thank-you-card">
          <div className="thank-you-badge">✓ Inquiry Submitted</div>
          <h1>Thank You{state.name ? `, ${state.name}` : ''}!</h1>
          <p className="public-lead">
            Your message has been safely delivered to the Sanmati Bhavan Warden administration desk.
            We typically respond within 24 working hours.
          </p>
          {state.referenceId && (
            <p className="reference-box">
              Reference ID: <code>{state.referenceId}</code>
            </p>
          )}
          <div className="public-cta-row">
            <Link to="/" className="btn-primary">Return to Portal Home</Link>
            <Link to="/faq" className="btn-secondary">Read Hostel FAQs</Link>
          </div>
        </section>
      </div>
    </PublicLayout>
  );
}

export default ThankYouPage;
