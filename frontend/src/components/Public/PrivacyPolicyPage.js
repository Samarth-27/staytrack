import React from 'react';
import { Link } from 'react-router-dom';
import PublicLayout from '../Common/PublicLayout';
import SeoHead from '../Common/SeoHead';

function PrivacyPolicyPage() {
  return (
    <PublicLayout>
      <SeoHead
        title="Privacy Policy & Analytics Disclosure | StayTrack"
        description="Privacy Policy for StayTrack and Sanmati Bhavan Hostel detailing Google Analytics telemetry, Cloudflare Turnstile spam protection, and student KYC security."
        path="/privacy-policy"
      />

      <div className="public-container narrow">
        <article className="public-card legal-prose">
          <h1>Privacy Policy &amp; Analytics Disclosure</h1>
          <p className="bio-meta">Last Updated: December 1, 2026 &bull; Sanmati Bhavan Hostel (StayTrack)</p>

          <h2>1. Information We Collect</h2>
          <p>
            StayTrack collects only information necessary for hostel administration and student residence operations:
            student registration details (name, room allotment, course, contact numbers, emergency guardian contacts,
            and KYC/Aadhaar verification details), monthly rent &amp; mess payment proofs, maintenance complaints, and
            inquiry messages submitted through our <Link to="/contact">Contact Form</Link>.
          </p>

          <h2>2. Google Analytics &amp; Usage Telemetry</h2>
          <p>
            When configured (`REACT_APP_GA_MEASUREMENT_ID`), StayTrack uses <strong>Google Analytics 4 (GA4)</strong> to
            measure page views, navigation health, and performance across public and portal screens. Google Analytics
            may set cookies or collect anonymized browser/device identifiers in accordance with Google&rsquo;s privacy
            terms. We never send student Aadhaar numbers, passwords, or payment screenshots to Google Analytics.
          </p>

          <h2>3. Spam &amp; Bot Protection</h2>
          <p>
            Our public forms (<Link to="/">Login</Link> and <Link to="/contact">Contact Inquiry</Link>) use
            Cloudflare Turnstile and/or server-signed cryptographic CAPTCHA challenges to block automated abuse and
            brute-force login attempts.
          </p>

          <h2>4. Security &amp; Access Controls</h2>
          <ul>
            <li>All traffic is enforced over HTTPS with strict Content Security Policy (CSP) and HSTS headers.</li>
            <li>Passwords are salted and hashed with bcrypt; uploaded UPI payment proofs are restricted behind authenticated, role-verified access checks and never served publicly.</li>
            <li>AI Copilot conversation logs expire automatically after 30 days via database TTL indexing.</li>
          </ul>

          <h2>5. Contact &amp; Data Requests</h2>
          <p>
            Current residents can update profile preferences inside the Student Dashboard or contact the Warden desk
            through our <Link to="/contact">Contact page</Link> or review <Link to="/faq">Hostel FAQs</Link>.
          </p>
        </article>
      </div>
    </PublicLayout>
  );
}

export default PrivacyPolicyPage;
