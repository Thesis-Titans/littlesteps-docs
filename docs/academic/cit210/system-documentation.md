# Software Documentation: LittleSteps

*Play Planning and Observation Companion for Caregivers of Young Children*

Submitted in Partial Fulfillment of the Requirements for **CIT 210 - Web Systems and Technologies**

- **Submitted By:** Acebuche, Nherie C.; Ardeña, Justin Ace D.; Benjamin, Mae Daniella Faith C.; Cadangin, Mark Alvin C.; Tamaño, Vincent John A. (BSIT-3A)
- **Submitted To:** Angelica Grace Simbran
- **Date:** December 4, 2026
- **Related Specifications:** [CIT 210 Final Project Requirements](CIT210_Final_Project_Requirements.md), [API Reference](../../api-reference.md)

---

## Abstract

Parents and caregivers of children aged 0 to 5 often use phones or tablets to keep toddlers busy during daily routines. Pediatric guidelines encourage active, screen-free play instead. LittleSteps is a responsive web app that helps a caregiver pick a short, safe, screen-free activity in under a minute and then put the device down. It also gives the caregiver a private place to write down what they observe.

The front end is built with React 19 and TypeScript. A Node.js and Express 5 server on Firebase Cloud Functions handles requests. Firebase Authentication and Cloud Firestore keep each caregiver's data private. The server connects to three outside services: Open Library for picture books, Open-Meteo for weather hints, and Google Gemini for play ideas. Each service has backup content ready in case it fails. The server checks all input and keeps every account's records separate. The system follows the Philippine Data Privacy Act (RA 10173).

**Keywords:** React web application, REST API integration, Express 5, Cloud Firestore, Open Library API, Open-Meteo API, generative AI safety, early childhood play, WCAG 2.2 AA.

---

## 1. Introduction

### 1.1 System Name and Background

**LittleSteps** is a Play Planning and Observation Companion for Caregivers of Young Children. It is a web app for adults, not a screen game for children. A caregiver opens it on a phone or computer, picks a short screen-free activity, and plays with the child. Afterward, the caregiver can write a private note that does not diagnose anything.

This document covers the LittleSteps React web application and its shared Node.js and Express REST API. The companion Flutter mobile client and deployment plan are maintained in separate project documents.

### 1.2 Objectives

The web system is designed around five core objectives:

1. **Outside and custom APIs:** Connect a React front end to a custom Express 5 REST server and to Open Library, Open-Meteo, and Google Gemini. The server keeps recent answers in memory (caching) and has backup content ready if a service fails.
2. **Responsive and accessible design:** Fit both desktop screens (1280 px wide) and mobile screens (375 to 414 px wide). Follow Web Content Accessibility Guidelines (WCAG) 2.2 AA on color contrast and keyboard use.
3. **Organized server-side data:** Keep each caregiver's records separate in Cloud Firestore. Serve reviewed early-learning content from the same database.
4. **Input checks and error recovery:** Check every JSON request on the server and block access to other accounts' records. Show clear loading, empty, error, and offline screens.
5. **Privacy and non-diagnostic wording:** Follow the data minimization rule in RA 10173, which means collecting only what is needed. The app does not ask for exact birthdates or photos. Journal entries stay out of offline caches and AI prompts. Caregivers can export or delete their data.

### 1.3 Scope and Delimitations

The web system covers the React web app, the shared Express REST server, Firebase Authentication, Cloud Firestore storage, and the three outside API connections. Evaluation used sample demo accounts. The system does not store child photos or exact birthdates. It does not screen for developmental problems or give medical diagnoses.

---

## 2. Problem

### 2.1 Who Is Affected

The main users are parents, guardians, and household caregivers of infants, toddlers, and preschoolers (ages 0 to 5) in Western Visayas and across the Philippines. Community Early Childhood Care and Development (ECCD) facilitators and daycare workers are secondary users. They recommend home play routines to families.

### 2.2 The Gap Between Guidance and Daily Practice

Early childhood is a key period for thinking, movement, language, and emotional growth. The World Health Organization (2019), the American Academy of Pediatrics (2016), and the Philippine Early Childhood Care and Development System Act (RA 12199, 2025) all support responsive adult-child interaction and active, screen-free play with everyday surroundings.

In practice, caregivers face two problems:

- **Limited time:** During household routines, caregivers rarely have time to look up play ideas that suit a child's age and use ordinary household items. A phone or tablet becomes the easy option.
- **Scattered records:** Notes and ideas kept in paper notebooks or handouts are easy to lose. This makes it hard to see a child's progress over time.

### 2.3 Why Existing Options Fall Short

- **Region and context:** Many parenting apps are built around Western homes and materials, which do not always match Philippine homes. A global parenting app project makes a related point. Its authors say they adapt content to each country's local setting, and they describe this as what sets their app apart from other popular parenting apps (Crouse et al., 2023).
- **Clinical framing:** Some developmental checklists give pass/fail scores that can worry caregivers for no good reason.
- **Open chatbots:** A general chatbot can suggest unsafe materials or give unverified medical advice. That is not acceptable for advice about young children.

### 2.4 Problem Statement

Caregivers of children aged 0 to 5 need a fast, local, and safe way to find screen-free play ideas that fit the materials and time they have. They also need a private place to note what they observe, without clinical pressure and without exposing the child's personal data.

---

## 3. Solution

### 3.1 Overview

LittleSteps addresses these gaps with a short path from opening the app to starting a reviewed activity matched to age, setting, time, and materials. Caregivers can record private, non-diagnostic observations, while the AI Idea Helper is restricted to reviewed content or safety-checked material adaptations.

### 3.2 Architecture and Technology Stack

The Express 5 server on Firebase Cloud Functions sits between the browser and everything else. It keeps outside credentials and database logic out of the browser. Every private request from the React app carries a Firebase ID token over HTTPS. The token is a signed proof that the caregiver signed in, and the server checks it each time. Fig. 1 shows the layout. Appendix A lists the packages and versions.

![LittleSteps Web System Architecture](figures/fig-1-web-architecture.svg)  
**Fig. 1.** Architecture connecting the React web client, Express backend API, Cloud Firestore, and external REST services.

### 3.3 External API Integration

A key reliability goal is to connect outside services in a way that still works when they are slow or down. All three services are called from the server, so the browser does not hold an API key. Fig. 2 shows how each service sits behind caching, safety checks, and backup content.

![External REST Integration, Caching, and AI Fallback Pipeline](figures/fig-2-api-ai-pipeline.svg)  
**Fig. 2.** How Open Library, Open-Meteo, and Google Gemini operate behind backend caching, safety checks, and fallbacks.

#### Open Library

The server passes book browse and search requests to Open Library. It formats the results (titles, authors, covers, and subjects) and keeps them in memory for 60 minutes. If Open Library times out or fails, the app loads a short list of books stored locally, so the book screens still show content. Caregivers can save favorite books to a child's Family Bookshelf, create a matching screen-free play idea, and add it to Today's plan.

#### Open-Meteo

Before asking Open-Meteo for weather, the server rounds the coordinates to two decimal places (about 1.1 km). The request has a 3-second timeout, and answers are cached for 60 minutes per rounded location. The server does not save location history. It turns the conditions into a short indoor or outdoor hint. If Open-Meteo cannot be reached, the Today banner is hidden.

This endpoint is public, so rounding, caching, and the short timeout limit how much traffic one user can send to Open-Meteo. The hourly limits described below apply to the AI endpoints. Open-Meteo's own free service is for non-commercial use and allows up to 10,000 calls a day, 5,000 an hour, and 600 a minute (Open-Meteo, n.d.).

#### Google Gemini

All AI requests run on the server. The server uses one fixed Gemini model version, set in its configuration, and an 8-second timeout. Each signed-in user can make 10 AI requests per hour, and each IP address can make 30. If three AI calls fail in a row, the server pauses further AI requests for 60 seconds (a circuit-breaker safeguard) and shows backup picks during the pause.

### 3.4 AI Safety Stages

When a caregiver enters household items that are not in the reviewed library, three checks run on the server to protect the child:

1. **Input Gate:** Rejects obvious hazards such as bleach, knives, fire, and medicine. It also blocks attempts to override the safety instructions. Ordinary items, misspellings, and Filipino or Hiligaynon words pass.
2. **Safety Evaluation:** Requires Gemini to check each household item against child-safety rules before it makes any "Material adaptation" card. It must not invent citations.
3. **Output Validator and Fallback:** Checks suggested activity IDs against the reviewed list and blocks unsafe or diagnostic wording. If any check fails, or the service times out or is down, the app shows reviewed picks labeled "Our picks". When adapting a single activity, it uses fast rule-based changes instead.

### 3.5 Data Storage, Privacy, and Security

Cloud Firestore stores each caregiver's data in its own branch. Many caregivers can share one database without seeing each other's records. This setup is called multi-tenant:

```text
/caregivers/{uid}
  └─ /children/{childId}
       ├─ /plans/{planId}
       ├─ /milestone_observations/{observationId}
       ├─ /journal_entries/{entryId}
       └─ /books/{bookId}
```

Reviewed catalogs (activities, developmental prompts, and rhymes) are stored apart from family records. Weekly summaries are calculated when requested. Each child and plan route checks ownership using the verified token. A missing ID and an ID that belongs to someone else both return the same 404 "not found" response, so IDs cannot be guessed to find other accounts.

The Express server adds security headers and request IDs, accepts requests only from approved origins, and limits request size to 100 KB. Private responses include a `no-store` caching header so browsers do not save them. Strict input validation rules (using Zod) reject unexpected fields, invalid characters, and out-of-range dates before touching the database. Under RA 10173, caregivers can download a JSON export of their records and permanently delete their account and all stored data. Appendix B lists the endpoints, and Appendix C lists the error responses.

### 3.6 Design Trade-offs

- **Express server vs. direct database calls from the browser:** The server adds one network step. In return, it keeps AI credentials hidden, checks every request in one place, applies the same ownership rules everywhere, and lets the React and Flutter apps share one API contract.
- **Guided forms vs. open chat:** Fixed fields (age band, setting, time, materials, and language) keep the task under a minute and avoid the risks of a general chatbot. They also collect less data, and they let the three safety checks and the backup picks work the same way every time.
- **Book details plus local rhymes vs. hosting full books:** The app shows only book details (title, author, cover, and subjects). This respects copyright and encourages families to read physical or library books. Built-in traditional rhymes help families who have no book at hand.

---

## 4. Features

Each feature below lists its screen route and the main server endpoints it uses.

### 4.1 Child Profiles

Caregivers add up to 20 children using only a nickname and an age band. The app does not ask for an exact birthdate, legal name, or photo. Choosing a child in the switcher updates every screen that depends on the child. Each screen resets when the child changes, so an unsaved draft for one child does not appear for another.

**Route and endpoints:** `/children` and `/children/:childId/edit`. Uses `/children`.

![Your Children screen](figures/react-desktop-children.png)  
*Fig. 3. Your Children screen showing nickname and age-band profiles without personal birthdates or photos.*

### 4.2 Today: Daily Play Plan

Today shows the active child's planned activities, including story-based and adapted activities. Quick filters include under 10 minutes, no materials needed, indoor, and outdoor. A caregiver can complete an activity in one tap and undo it. An optional weather banner suggests indoor or outdoor play and opens the Idea Helper with "Where will you play?" already chosen.

**Route and endpoints:** `/today`. Uses `/children/:id/plans` and `/catalog/weather`.

![Today screen](figures/react-desktop-today.png)  
*Fig. 4. Today screen showing planned activities, quick filters, and one-tap completion with Undo.*

### 4.3 Explore: Activities, Books, and Rhymes

Explore has four tabs: Activities, Storybooks, Our Bookshelf, and Read & Sing Together. It offers reviewed English activities for all age bands, selected Filipino and Hiligaynon activities, Open Library picture-book search, a saved Family Bookshelf, and traditional Philippine rhymes. Caregivers can filter by age and play area, then open an activity to read its steps and safety notes. From there, they can adapt the activity or add it straight to Today's plan. A Story Companion turns a saved book into a screen-free play idea.

**Route and endpoints:** `/explore`. Uses `/catalog/activities`, `/catalog/rhymes`, `/catalog/books`, `/children/:id/books`, and the `/ai` endpoints.

![Explore screen](figures/react-desktop-explore.png)  
*Fig. 5. Explore screen showing activity cards, age and play-area filters, and direct planning actions.*

### 4.4 Milestone Observations

Age-appropriate prompts are grouped by play area. A caregiver picks a calm status (Seen on, Not seen yet, or Not sure) and can add a dated note. The screen shows no clinical scores, pass/fail grades, or delay labels.

**Route and endpoints:** `/milestones`. Uses `/catalog/milestones` and `/children/:id/milestones`.

![Milestones screen](figures/react-desktop-milestones.png)  
*Fig. 6. Milestones screen showing play-area prompts and non-diagnostic observation controls.*

### 4.5 Private Journal

Each child has a private notebook. Caregivers can create, edit, filter by date, and delete notes. Journal entries are kept out of browser caches and are not sent to any AI endpoint.

**Route and endpoints:** `/journal`. Uses `/children/:id/journal`.

![Journal screen](figures/react-desktop-journal.png)  
*Fig. 7. Private Journal screen showing the side-by-side note composer and dated observation feed.*

### 4.6 This Week: Weekly Reflection

This screen counts completed activities and milestone observations for a Monday to Sunday week. It shows a breakdown by play area and a supportive message for quiet weeks.

**Route and endpoints:** `/this-week`. Uses `/children/:id/summary/weekly`.

![This Week screen](figures/react-desktop-this-week.png)  
*Fig. 8. This Week screen showing completed activity counts, milestone counts, and play-area breakdown.*

### 4.7 AI Idea Helper

The Idea Helper asks for the materials on hand, the time available, the indoor or outdoor setting, the language (English, Filipino, or Hiligaynon), and the age band. It returns reviewed activities labeled "Suggested by AI". When custom items match nothing in the catalog, it returns safety-checked "Material adaptation" cards. Every result carries a note that it does not diagnose. If the service is slow, over its limit, or offline, the app shows reviewed catalog picks labeled "Our picks".

**Route and endpoints:** Opens from `/explore` and from the Today weather banner. Uses `/ai/recommendations`, `/ai/story-activity`, and `/ai/adapt`.

![AI Idea Helper results](figures/react-desktop-ai-helper.png)  
*Fig. 9. AI Idea Helper showing safety-checked activity recommendations and non-diagnostic framing.*

### 4.8 Account and Privacy Controls

Caregivers sign in with email and password and can reset their password. They can read the RA 10173 privacy notice, export their data as JSON, and delete their account permanently.

**Route and endpoints:** `/account` and its sub-pages. Uses `/me` (profile lookup and account deletion) and `/me/export`.

![Account and Privacy screen](figures/react-desktop-account.png)  
*Fig. 10. Account and Privacy screen showing child management, settings, privacy notice, and sign-out controls.*

---

## 5. Testing, Limitations, and Next Steps

### 5.1 Testing

The system was checked in four ways:

1. **Server checks:** Automated tests for input rules, account separation, the 20-child limit, AI request limits, and safety filtering.
2. **Web interface tests:** Automated tests for protected routes, Explore and Bookshelf, Today completion and Undo, forms, weekly summaries, and offline cache rules.
3. **Caregiver walkthroughs:** Informal walkthroughs of everyday tasks.
4. **Usability and accessibility review:** Team members reviewed the web and mobile screens against Nielsen's 10 usability heuristics and the WCAG 2.2 AA checklists.

*Automated verification covers 462 server tests across 23 test suites and 351 web interface tests across 38 test suites, all passing. Usability evaluation included an informal caregiver walkthrough with 2 participants and a heuristic and WCAG 2.2 AA review by 5 team evaluators.*

### 5.2 Usability and Accessibility Changes

The walkthroughs and the heuristic review led to these changes:

- **Contrast:** Secondary text was darkened to `#5A6A64` (5.7:1 on white, passing the 4.5:1 WCAG AA minimum). Input borders use `#7E8C86` (3.5:1 on white, passing the 3:1 UI component minimum), and brand orange (`#EC6A2C`) is reserved for decorative illustrations rather than UI text.
- **Icons and wording:** Emoji were replaced with consistent SVG icons. Clinical words such as assessment, score, and streak were removed from visible text.
- **Fewer steps:** Open Library search, the Family Bookshelf, and the weather hint now lead straight into planning and the Idea Helper.
- **Offline behavior:** When the connection drops, a banner appears. Plans and catalogs loaded during the session stay readable, saving is disabled, and journal notes are not cached.
- **Layout:** The desktop layout has a sidebar (1280 px) that becomes a bottom bar on mobile (375 to 414 px). Touch targets are 48 × 48 px, focus outlines are visible, and content sits in a 1160 px frame.

### 5.3 Deployment

The app is hosted on Firebase Hosting (`https://littlesteps-app-cict.web.app`). It connects over HTTPS to the Express API on Cloud Functions, which uses seeded Firestore catalogs. For local development and testing, a startup script launches the Firebase emulators and the web development server together with sample data.

### 5.4 Limitations

These limits apply to the current version:

- **Offline cache:** Saved plans and catalogs last only for the current browser session.
- **Sample data:** Evaluation used sample records, not real households.
- **Content review:** Catalog content follows WHO, AAP, and ECCD references but has not had a formal review by a specialist.
- **Language coverage:** Filipino and Hiligaynon activities cover selected age bands only. Other age bands use age-matched reviewed activities, and fixed screen labels are in English.

### 5.5 Next Steps

Planned work includes saving offline data in the browser across restarts, full Filipino and Hiligaynon activity coverage, complete interface translations, and specialist review before any community use.

---

## References

American Academy of Pediatrics Council on Communications and Media. (2016). Media and young minds. *Pediatrics*, 138(5), e20162591. https://doi.org/10.1542/peds.2016-2591

Crouse, J. J., LaMonica, H. M., Song, Y. J. C., Boulton, K. A., Rohleder, C., DeMayo, M. M., Wilson, C. E., Loblay, V., Hindmarsh, G., Stratigos, T., Krausz, M., Foo, N., Teo, M., Hunter, A., Guastella, A. J., Banati, R. B., Troy, J., & Hickie, I. B. (2023). Designing an app for parents and caregivers to promote cognitive and socioemotional development and well-being among children aged 0 to 5 years in diverse cultural settings: Scientific framework. *JMIR Pediatrics and Parenting, 6*, e38921. https://doi.org/10.2196/38921

Express.js. (2025). *Express 5 API reference*. OpenJS Foundation. https://expressjs.com/en/5x/api.html

Google AI for Developers. (2025). *Gemini API REST reference (v1beta)*. https://ai.google.dev/api

Google Firebase. (2025). *Cloud Functions for Firebase (2nd generation) and Cloud Firestore documentation*. https://firebase.google.com/docs

Internet Archive. (2025). *Open Library Developer Center: Subjects and Search REST APIs*. https://openlibrary.org/developers/api

Nielsen, J. (1994). *10 usability heuristics for user interface design*. Nielsen Norman Group. https://www.nngroup.com/articles/ten-usability-heuristics/

Open-Meteo. (n.d.). *Terms and privacy*. https://open-meteo.com/en/terms

Open-Meteo. (2025). *Weather Forecast API documentation (CC BY 4.0)*. https://open-meteo.com/en/docs

OWASP Foundation. (2023). *OWASP API Security Top 10:2023 — API1:2023 Broken Object Level Authorization*. https://owasp.org/API-Security/

React Team. (2025). *React 19 documentation*. Meta Platforms, Inc. https://react.dev/

Republic of the Philippines. (2012). *Data Privacy Act of 2012* (Republic Act No. 10173). Official Gazette of the Republic of the Philippines.

Republic of the Philippines. (2025). *Early Childhood Care and Development (ECCD) System Act* (Republic Act No. 12199). Official Gazette of the Republic of the Philippines.

World Health Organization. (2019). *Guidelines on physical activity, sedentary behaviour and sleep for children under 5 years of age*. World Health Organization. https://www.who.int/publications/i/item/9789241550536

World Wide Web Consortium (W3C). (2023). *Web Content Accessibility Guidelines (WCAG) 2.2*. https://www.w3.org/TR/WCAG22/

---

## Appendix A. Technology Stack and Package Versions

| Layer | Technology / Package | Version | Role |
|---|---|---|---|
| Web Frontend | `react`, `react-dom`, `react-router-dom` | React `^19.1.1`, Router `^7.18.5` | Single-page web app with protected routing and responsive navigation |
| Language & Bundler | `typescript`, `vite` | TypeScript `~5.9.2`, Vite `^6.3.5` | Type-safe UI components and production builds |
| Authentication SDK | `firebase` (Web SDK) | `^12.2.1` | Email/password sign-in, password reset, and session tokens |
| Styling System | CSS3 Custom Properties | CSS3 | Shared color, spacing, and contrast rules |
| Backend Server | Node.js, `express`, `firebase-functions` | Node `22`, Express `^5.1.0`, Functions `^6.4.0` | Cloud API gateway for routing, auth checks, caching, and error envelopes |
| Security & Validation | `zod`, `helmet`, `cors` | `^4.1.0`, `^8.1.0`, `^2.8.5` | Input schema checks, HTTP security headers, and origin restrictions |
| Database & Admin | `firebase-admin` | `^13.5.0` | Server-side token verification and Cloud Firestore persistence |
| External REST APIs | Open Library, Open-Meteo, Google Gemini | REST / JSON | Picture books, local weather hints, and AI play ideas |

## Appendix B. REST API Endpoints

| Feature Area | Method & Endpoint | Auth | Purpose |
|---|---|---|---|
| Health Probes | `GET /health`, `GET /ready` | Public | Server liveness and database readiness checks |
| Caregiver Account | `GET /api/v1/me`, `GET /api/v1/me/export`, `DELETE /api/v1/me` | Required | Account lookup, JSON data export, and full account deletion |
| Child Profiles | `GET`, `POST /api/v1/children`; `GET`, `PATCH`, `DELETE /api/v1/children/:id` | Required | Manage child profiles (20-child cap) |
| Daily Plans | `GET`, `POST /api/v1/children/:id/plans`; `PATCH`, `DELETE .../plans/:planId` | Required | Schedule activities (deduplicated per child and date) and toggle completion |
| Milestones | `GET`, `POST /api/v1/children/:id/milestones`; `PATCH .../milestones/:id` | Required | Record observational milestone status and notes |
| Private Journal | `GET`, `POST /api/v1/children/:id/journal`; `PATCH`, `DELETE .../journal/:id` | Required | Store, edit, filter, and delete private notes |
| Family Bookshelf | `GET`, `POST /api/v1/children/:id/books`; `DELETE .../books/:bookId` | Required | Save picture books from Open Library |
| Weekly Summary | `GET /api/v1/children/:id/summary/weekly` | Required | Summarize Monday-to-Sunday activity and milestone counts |
| Public Catalogs | `GET /api/v1/catalog/activities`, `/milestones`, `/rhymes` | Public | Serve reviewed activities, milestone prompts, and rhymes |
| External Proxies | `GET /api/v1/catalog/books`, `/books/search`, `/weather` | Public | Cached Open Library book search and Open-Meteo weather hint |
| AI Assistant | `POST /api/v1/ai/recommendations`, `/story-activity`, `/adapt` | Required | Rate-limited play ideas, story companions, and activity adaptations |

## Appendix C. Standard Error Responses

Every error response from the API uses the JSON structure `{ error: { code, message, requestId } }`.

| HTTP Status | Error Code | Condition | Client Behavior |
|---|---|---|---|
| `400` / `422` | `INVALID_INPUT`, `INVALID_JSON` | Invalid fields, malformed JSON, out-of-range dates, or > 20 children | Shows field-level guidance without clearing typed inputs |
| `401` | `UNAUTHENTICATED` | Missing or expired Firebase ID token | Redirects to the Sign-In screen |
| `403` | `ORIGIN_NOT_ALLOWED` | Request from an unapproved browser origin | Blocked at server origin policy before reaching app data |
| `404` | `RESOURCE_NOT_FOUND` | Missing record or record belonging to another account | Shows a neutral not-found state without exposing other IDs |
| `413` | `PAYLOAD_TOO_LARGE` | Request body exceeds 100 KB | Prompts the caregiver to shorten the input |
| `429` | `RATE_LIMIT_EXCEEDED` | Hourly AI limit reached (10/user or 30/IP) | Shows a calm cooldown message and catalog browsing |
| `500` / `503` | `INTERNAL_ERROR`, `SERVICE_UNAVAILABLE` | Server or upstream service outage | Displays an inline Retry button and keeps form inputs |
