import React from 'react';
import { Link } from 'react-router-dom';
import PublicLayout from '../Common/PublicLayout';
import SeoHead from '../Common/SeoHead';

function NotFoundPage() {
  return (
    <PublicLayout>
      <SeoHead
        title="Page Not Found (404) | StayTrack Hostel"
        description="The requested StayTrack page could not be found. Return to Sanmati Bhavan Hostel login, FAQs, or contact form."
        path="/404"
        noindex={true}
      />

      <div className="public-container narrow">
        <section className="public-card not-found-card">
          <div className="not-found-code">404</div>
          <h1>Page Not Found</h1>
          <p className="public-lead">
            The URL you requested does not exist or has moved. Use the links below to continue navigating StayTrack.
          </p>
          <div className="public-cta-row">
            <Link to="/" className="btn-primary">Go to Portal Login</Link>
            <Link to="/faq" className="btn-secondary">Browse FAQs &amp; Reviews</Link>
            <Link to="/contact" className="btn-secondary">Contact Hostel</Link>
          </div>
        </section>
      </div>
    </PublicLayout>
  );
}

export default NotFoundPage;
