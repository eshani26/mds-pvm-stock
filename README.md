# MDS PVM Stock

Daily store IN/OUT, stock balance, daily report, stock card, company invoices, items, print sheets and Excel export
for the Perfetti Van Melle distributorship (Badulla territory).

- Frontend: React + TypeScript + Vite, installable PWA, works offline (IndexedDB outbox, syncs when online)
- Database: Supabase (PostgreSQL). Schema + first data: `database/MDS_PVM_database_setup.sql`
- Login: Supabase Auth email/password (create users in Supabase > Authentication > Users; turn sign-ups off)

## Run / build
    npm install
    npm run dev      # local
    npm run build    # output in dist/ -> upload to GitHub Pages / Netlify / Vercel

The Supabase URL and publishable key are in `src/data.ts`. The publishable key is public by design;
data is protected by login + Row Level Security.
