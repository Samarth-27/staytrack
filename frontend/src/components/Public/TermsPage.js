import React from 'react';
import { Link } from 'react-router-dom';
import PublicLayout from '../Common/PublicLayout';
import SeoHead from '../Common/SeoHead';

function TermsPage() {
  return (
    <PublicLayout>
      <SeoHead
        title="Terms & Conditions | StayTrack Hostel Portal"
        description="Official Terms and Conditions for StayTrack and Sanmati Bhavan Hostel governing residency rules, monthly rent & mess dues, late fees, and portal usage."
        path="/terms"
      />

      <div className="public-container narrow">
        <article className="public-card legal-prose">
          <h1>Terms &amp; Conditions</h1>
          <p className="bio-meta">Last Updated: December 1, 2026 &bull; Sanmati Bhavan Hostel (StayTrack)</p>

          <h2>1. Portal &amp; Residency Acceptance</h2>
          <p>
            By accessing the StayTrack platform or submitting an inquiry or resident login for Sanmati Bhavan Hostel,
            you agree to abide by these Terms &amp; Conditions and our <Link to="/privacy-policy">Privacy Policy</Link>.
          </p>

          <h2>2. Room Allocation &amp; Residence Conduct</h2>
          <ul>
            <li>Double-occupancy rooms (Rooms 101–118 and 201–221) are allotted solely by the Hostel Warden.</li>
            <li>Residents must maintain valid KYC, student academic enrollment details, and emergency guardian contact records inside their portal profile.</li>
            <li>Damages to hostel property beyond routine wear may be deducted during security deposit clearance.</li>
          </ul>

          <h2>3. Monthly Fee Schedule &amp; Late Penalties</h2>
          <ul>
            <li>Standard monthly accommodation rent is ₹3,500 and monthly mess fee is ₹5,000 (₹8,500 total) unless otherwise revised with notice.</li>
            <li>Monthly fees are due by the <strong>5th of each month</strong>. Unpaid dues after the grace period incur a late fee of <strong>₹100 per day</strong> unless explicitly waived by the Warden.</li>
            <li>Uploaded UPI payment receipts are verified by hostel administration before PDF fee receipts are marked settled.</li>
          </ul>

          <h2>4. Security Deposit &amp; Checkout Clearance</h2>
          <p>
            Residents vacating the hostel must submit a checkout request, return room keys, and pass suite inspection.
            Net security deposit refunds (after any applicable dues or damage deductions) are settled to the resident&rsquo;s
            verified UPI or bank account.
          </p>

          <h2>5. Acceptable Use &amp; Account Security</h2>
          <p>
            Users must keep login credentials confidential and must not attempt automated scraping, unauthorized API
            access, or submission of falsified payment proofs. Violations may result in account suspension or disciplinary action.
          </p>

          <h2>6. Contact</h2>
          <p>
            For questions regarding these terms, reach out via the <Link to="/contact">Contact page</Link> or review our <Link to="/faq">Hostel FAQs</Link>.
          </p>
        </article>
      </div>
    </PublicLayout>
  );
}

export default TermsPage;
