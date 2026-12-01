import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import PublicLayout from '../Common/PublicLayout';
import SeoHead from '../Common/SeoHead';

const FAQS = [
  {
    q: 'What is the monthly hostel rent and mess fee at Sanmati Bhavan?',
    a: 'Monthly accommodation is ₹3,500 per student (double-occupancy room) and monthly mess charges are ₹5,000, totaling ₹8,500 per billing cycle. Digital PDF receipts are available instantly inside your Student Dashboard after payment verification.'
  },
  {
    q: 'When are monthly hostel fees due, and how do late fees work?',
    a: 'Fees are due by the 5th of every month (grace reminders run through the 8th). A late fee penalty of ₹100/day applies on overdue balances unless waived by the Warden for approved reasons.'
  },
  {
    q: 'How are rooms numbered and allocated across floors?',
    a: 'Sanmati Bhavan operates 39 double-occupancy rooms (78 resident beds total): Rooms 101–118 on Floor 1 and Rooms 201–221 on Floor 2. Room transfers and allocations are managed directly by the Hostel Warden.'
  },
  {
    q: 'How does the ₹5,000 security deposit refund work upon hostel exit?',
    a: 'Students submit a self-service checkout request with bank/UPI details in their portal. Once room keys and inspection pass clearance with the Warden, the net refund is settled via UPI, Bank Transfer, or Cash with a verifiable transaction reference.'
  },
  {
    q: 'How do residents report plumbing, electrical, or Wi-Fi complaints?',
    a: 'Students can log maintenance tickets from the Complaints tab or directly via the StayTrack AI Copilot, as well as respond to active Service Polls (plumber, electrician, carpenter, cleaning) dispatched by the Warden.'
  }
];

const TESTIMONIALS = [
  {
    name: 'Aarav Sharma',
    meta: 'Room 101 • B.Tech CSE (2nd Year)',
    quote: 'Downloading verified monthly fee receipts as PDFs for my college reimbursement takes two clicks now. Splitting mess and rent UPI screenshots with instant tracking removed all confusion.'
  },
  {
    name: 'Rohan Deshmukh',
    meta: 'Room 107 • B.Tech Mechanical (3rd Year)',
    quote: 'When the Warden launches a plumber or electrician service poll before scheduled maintenance visits, we mark our room issue in seconds instead of waiting days for follow-ups.'
  },
  {
    name: 'Ishaan Jain',
    meta: 'Room 221 • B.Tech CSE (1st Year)',
    quote: 'Checking room details, active polls, and pending dues directly through the hostel AI Copilot is super convenient during exam weeks.'
  }
];

function FaqPage() {
  const [openIndex, setOpenIndex] = useState(0);

  return (
    <PublicLayout>
      <SeoHead
        title="Hostel Rules, FAQs & Resident Reviews | StayTrack"
        description="Read Sanmati Bhavan Hostel rules, monthly mess & rent breakdown (Rs 8,500), security deposit clearance, resident testimonials, and leadership bios."
        path="/faq"
      />

      <div className="public-container">
        <section className="public-hero-box">
          <h1>Sanmati Bhavan Hostel Guide, FAQs &amp; Reviews</h1>
          <p>
            Everything prospective students and parents need to know about our 39-room campus residence,
            fee transparency, maintenance SLAs, and the team running StayTrack.
          </p>
          <div className="public-cta-row">
            <Link to="/contact" className="btn-cta-primary">Apply for Hostel Admission &rarr;</Link>
            <Link to="/" className="btn-secondary">Existing Resident Login</Link>
          </div>
        </section>

        <section className="public-section">
          <h2>Frequently Asked Questions</h2>
          <div className="faq-list">
            {FAQS.map((item, idx) => {
              const isOpen = openIndex === idx;
              return (
                <div key={item.q} className="faq-item">
                  <button
                    type="button"
                    className="faq-question"
                    aria-expanded={isOpen}
                    onClick={() => setOpenIndex(isOpen ? -1 : idx)}
                  >
                    <span>{item.q}</span>
                    <span>{isOpen ? '−' : '+'}</span>
                  </button>
                  {isOpen && <p className="faq-answer">{item.a}</p>}
                </div>
              );
            })}
          </div>
        </section>

        <section className="public-section">
          <h2>Resident Testimonials &amp; Live Hostel Capacity</h2>
          <div className="public-stats-strip">
            <div className="public-stat-pill"><strong>39</strong><span>Rooms (101–118, 201–221)</span></div>
            <div className="public-stat-pill"><strong>78</strong><span>Resident Capacity</span></div>
            <div className="public-stat-pill"><strong>₹8,500/mo</strong><span>Rent + Mess All-Inclusive</span></div>
          </div>
          <div className="public-grid-3">
            {TESTIMONIALS.map((t) => (
              <article key={t.name} className="public-card">
                <p className="testimonial-quote">&ldquo;{t.quote}&rdquo;</p>
                <div className="testimonial-author">
                  <strong>{t.name}</strong>
                  <span>{t.meta}</span>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="public-section">
          <h2>Author &amp; Hostel Management Bios</h2>
          <div className="public-grid-2">
            <article className="public-card">
              <h3>Samarth Jain — Platform Architect &amp; Author</h3>
              <p className="bio-meta">B.Tech Computer Science &amp; Engineering (2027), JECRC University, Jaipur</p>
              <p>
                Built StayTrack to modernize student housing operations with role-scoped AI Copilots,
                cryptographic receipt auditing, automated fee reminders, and real-time room inventory tracking.
              </p>
            </article>
            <article className="public-card">
              <h3>Sanmati Bhavan Hostel Administration</h3>
              <p className="bio-meta">Resident Warden &amp; Property Management Desk</p>
              <p>
                Oversees daily mess quality, campus security, preventive maintenance polls, and transparent
                security deposit settlements across Floor 1 and Floor 2 suites.
              </p>
            </article>
          </div>
        </section>
      </div>
    </PublicLayout>
  );
}

export default FaqPage;
