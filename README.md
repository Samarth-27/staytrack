# StayTrack — Enterprise Hostel Operations & AI Copilot OS

![StayTrack Hero Banner](docs/images/hero-banner.jpg)

[![Frontend - Vercel](https://img.shields.io/badge/Frontend-Vercel-000000?logo=vercel)](https://staytrack-nine.vercel.app)
[![Backend - Render](https://img.shields.io/badge/Backend-Render-46E3B7?logo=render)](https://staytrack-backend-ijng.onrender.com)
[![Database - MongoDB Atlas](https://img.shields.io/badge/Database-MongoDB%20Atlas-47A248?logo=mongodb)](https://www.mongodb.com/)
[![AI Engine - Groq Cloud](https://img.shields.io/badge/AI%20Engine-Groq%20LPU-F55036)](https://groq.com)
[![React 18](https://img.shields.io/badge/React-18.2-61DAFB?logo=react)](https://react.dev/)
[![Express 5](https://img.shields.io/badge/Express-5.2-303030?logo=express)](https://expressjs.com/)

StayTrack is an end-to-end hostel operations platform built for **Sanmati Bhavan Hostel**. It replaces manual registers and fragmented messaging groups with role-scoped portals for **Owners**, **Wardens**, and **Students**—combining multi-mode fee accounting, monthly financial reporting, live seat-level room allocation, service dispatch polling, KYC dossier management, and a Groq-powered AI Copilot.

---

## Live Deployment & Routes

- **Production Web App:** [https://staytrack-nine.vercel.app](https://staytrack-nine.vercel.app)
- **Production Backend API:** [https://staytrack-backend-ijng.onrender.com](https://staytrack-backend-ijng.onrender.com)
- **API Health Check:** [https://staytrack-backend-ijng.onrender.com/api/health](https://staytrack-backend-ijng.onrender.com/api/health)

| Portal / Page | Path | Access |
|---|---|---|
| Login Portal | `/` | Public (CAPTCHA + JWT) |
| Owner Console | `/ops-owner-portal` | Owner role |
| Warden Operations Desk | `/ops-warden-portal` | Warden role |
| Student Resident Portal | `/student` | Student role |
| FAQs & Testimonials | `/faq` | Public (SEO indexed) |
| Admission Inquiry | `/contact` | Public (Cloudflare Turnstile spam protection) |
| Privacy Policy & Terms | `/privacy-policy`, `/terms` | Public |

---

## Visual Walkthrough

### 1. Warden Operations Dashboard & Monthly Fee Reporting

Wardens get a current-month financial snapshot (**Month Fee**, **Received**, **Pending**), an interactive **Monthly Payment Report** table with collection progress bars, room occupancy tracking (including partial-bed vacancies such as `1/2`), and a Markdown-capable **AI Copilot** drawer.

![Warden Dashboard Monthly Payment and AI Copilot Preview](docs/images/warden-dashboard-preview.jpg)

### 2. Student Resident Portal — Flexible Payments & PDF Receipts

Students can settle monthly Mess (`₹5,000`) and Room Rent (`₹3,500`) dues through flexible payment modes, inspect real-time remaining balances on partial payments, view uploaded proofs securely, and download instant vector-rendered PDF fee receipts.

![Student Resident Portal Payment Plans and PDF Receipt](docs/images/student-portal-payments.jpg)

### 3. System & Security Architecture

![StayTrack System and Security Architecture Diagram](docs/images/system-architecture.jpg)

---

## Core Capabilities

### Financial Ledger & Monthly-Wise Reporting
- **Multi-Mode Fee Collection (`StudentPayments.js`, `studentRoutes.js`):**
  - **Full Online (With Proofs):** Server-validated Mess & Rent transaction IDs plus compressed JPEG/PNG/WebP proof uploads verified by magic bytes (`validateImageDataUri`).
  - **Full Cash (Offline):** Direct cash payment recording for Warden verification.
  - **Half Online + Half Cash Split:** Supports 50/50 or component split (Online + Cash) in a single transaction.
  - **Half / Partial Fee:** Pay 50% (`₹4,250`), Mess Only (`₹5,000`), or Rent Only (`₹3,500`) while keeping the full monthly bill (`₹8,500`) intact so remaining balances stay tracked until cleared.
- **Current-Month & Historical Monthly Reports (`MonthlySummaryPanel.js`, `paymentMonthlyReport.js`):**
  - Defaults summary cards to the active billing month instead of mixing historical months.
  - Per-month table with online/cash totals, paid/unpaid counts, collection percentage bar, student search, status filtering, and structured monthly PDF reports (`jspdf` + `jspdf-autotable`).
- **Automated Billing & Late Penalties (`paymentGenerator.js`):** Auto-generates missing monthly records and applies late fees after the 8th (with Warden waive-penalty support).

### Live Room Occupancy & Student Dossiers
- **Seat-Level Vacancy Engine (`helpers.js`, `WardenRooms.js`):** Computes room occupancy directly from non-archived student assignments so partially occupied rooms (e.g., `1/2` seats filled) count toward vacant rooms and remaining available seats.
- **Student Directory & KYC Dossier (`StudentProfile.js`, `StudentDossierModal.js`):** Tracks Aadhaar (masked in UI), academic details, parent/guardian & emergency contacts, hostel/leave presence status, and printable resident dossiers.
- **Security Deposit Exchange (`SecurityDepositList.js`):** Automated room release and deduction/refund clearance workflow upon student checkout.

### Autonomous AI Copilot (`aiRouter.js`, `aiTools.js`, `ChatMarkdown.js`)
- Powered by **Groq Cloud** (`llama-3.1-8b-instant` with dynamic model fallback) and role-scoped function calling (`listStudents`, `getRoomOccupancy`, `getPaidPayments`, `getPaymentReport`, `createPoll`, `getPollResults`, `allocateRoom`).
- Integrated RAG context lookup (`ragService.js`) and 30-day TTL session memory (`aiMemoryService.js`).
- Renders formatted Markdown headings, bullet lists, code pills, and scrollable tables natively inside an expandable dark-mode chat widget.

### Security Hardening & SEO
- **Authentication & Access Control:** JWT verification against active database records (`auth.js`), server-generated math CAPTCHA on login, rate-limited endpoints (`express-rate-limit`), and non-standard operational routes (`/ops-owner-portal`, `/ops-warden-portal`).
- **Input & Transport Security:** `helmet` security headers, strict CORS allowlist, HTTP-to-HTTPS canonical redirect in production, recursive NoSQL/prototype-pollution key sanitization (`sanitizeRequest`), and authenticated proof streaming.
- **Public SEO & Compliance:** Route-level `<SeoHead>` meta tags and Open Graph previews, `sitemap.xml`, `robots.txt`, cookie consent banner, Privacy Policy, Terms & Conditions, custom 404 page, and Cloudflare Turnstile bot protection on Admission Inquiry (`/contact`).

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 18, React Router DOM 6, Axios, Lucide React, DOMPurify, jsPDF, jsPDF-AutoTable, Custom Dark Design System CSS |
| **Backend** | Node.js, Express 5, Mongoose 9, `jsonwebtoken`, `bcryptjs`, `helmet`, `cors`, `express-rate-limit`, `sanitize-html`, `node-cron`, `nodemailer` |
| **AI & Caching** | Groq SDK (`groq-sdk`), Google GenAI SDK, Redis (`ioredis` with automatic in-memory fallback) |
| **Database & Hosting** | MongoDB Atlas, Vercel (Frontend CDN), Render (Backend Web Service) |

---

## Repository Structure

```text
staytrack/
├── backend/
│   ├── middleware/        # JWT auth, role checks, NoSQL sanitization, safe error responses
│   ├── models/            # Mongoose schemas (User, Room, Payment, Complaint, Poll, AuditLog, SecurityDeposit, AIMemory)
│   ├── routes/            # Express routes (auth, owner, warden, wardenExtended, student, ai, polls, securityDeposits, public, webhooks)
│   ├── src/               # TypeScript server entrypoint & models
│   ├── utils/             # AI router, Groq client, Mongoose AI tools, RAG, payment generator, cache service, room snapshot helpers
│   ├── server.js          # Express application entrypoint
│   └── package.json
├── frontend/
│   ├── public/            # index.html, og-preview.png, robots.txt, sitemap.xml, icons
│   ├── src/
│   │   ├── api/           # Axios client & protected screenshot fetcher
│   │   ├── components/    # Auth, Owner, Warden, Student, Public SEO pages, AIChatWidget, ChatMarkdown, MonthlySummaryPanel
│   │   ├── utils/         # PDF fee receipt generator & monthly payment report helpers
│   │   ├── App.js         # Route definitions & role guards
│   │   └── App.css        # Responsive dark-mode design system
│   └── package.json
├── docs/
│   ├── images/            # README visual banners, previews, and architecture diagram
│   └── *.md               # PRD, Architecture, Database, API, Security & Setup documentation
└── render.yaml            # Render deployment configuration
```

---

## Local Setup

### Prerequisites
- Node.js `v18+` (Node 22 LTS recommended)
- MongoDB Atlas connection string or local MongoDB instance
- Groq API key ([https://console.groq.com](https://console.groq.com))

### 1. Backend Setup
```bash
cd backend
npm install
cp .env.example .env
```

Configure `backend/.env` with your MongoDB URI, `JWT_SECRET`, `GROQ_API_KEY`, and optional `REDIS_URL`, then start the server:
```bash
npm run dev
```

Verify backend security & Mongoose query checks:
```bash
npx tsc --noEmit
```

### 2. Frontend Setup
```bash
cd frontend
npm install
npm start
```

The React development server starts at `http://localhost:3000`. To create an optimized production bundle:
```bash
npm run build
```

---

## Documentation Index

Additional engineering specs are available in `docs/`:
- [Architecture Overview](docs/3.%20ARCHITECTURE.md)
- [Database Schema Design](docs/4.%20DATABASE.md)
- [REST API Reference](docs/5.%20API.md)
- [Authentication & Security](docs/11.%20Authentication%20%26%20Security.md)
- [Setup & Deployment](docs/9.%20Setup.md)

---

## License

Developed for **Sanmati Bhavan Campus Hostels**. Released under the **ISC / MIT** license.
