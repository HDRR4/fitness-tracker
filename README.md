# IronLog

יומן אימוני כוח בעברית לאייפון. הממשק הסטטי משתמש ב־Supabase Auth וב־PostgreSQL של הפרויקט הקיים.

- [אפיון](docs/specification.he.md)
- [ארכיטקטורה, תוצאות בדיקה ותחזוקה](docs/operations.he.md)

להרצה מקומית, הפעילו `python3 -m http.server 8000 --directory dist` ופתחו את `http://localhost:8000`. בדיקות מעטפת והרכיבים הסטטיים מורצות באמצעות `node --check dist/app.js`, `node --check dist/sw.js` ו־`node --test`.
