# Landing page — WhatsApp Sticker Bot

Static Arabic-first landing page for the project. No build step and no runtime
dependencies: plain HTML, CSS and a small progressive-enhancement script.

## Local preview

```bash
npx serve site
# or
python -m http.server 8080 --directory site
```

Open `http://localhost:8080/`.

## Deploy to GitHub Pages

The repository includes `.github/workflows/pages.yml`. After pushing to `main`:

1. Open **Settings → Pages** in the GitHub repository.
2. Set **Source** to **GitHub Actions**.
3. Run the **Deploy landing page** workflow (or push to `main`).

The expected URL is:

```text
https://rn0x.github.io/whatsapp-sticker/
```

## What is included

- Responsive RTL landing page with hero, features, architecture, examples,
  commands, community, FAQ, self-host instructions and a 50-hashtag tag cloud.
- SEO metadata: canonical URL, Open Graph, Twitter cards, JSON-LD
  (`WebSite`, `SoftwareApplication`, `FAQPage`), `robots.txt` and `sitemap.xml`.
- Accessibility: skip link, keyboard navigation, focus styles, reduced-motion
  support, semantic landmarks and alt text.
- Performance: static files, WebP screenshots, a JPEG social image, preloaded
  hero image, lazy-loaded below-the-fold images and no external fonts or
  analytics.

## Important notes

- The bot number is intentionally visible and marked as **changeable**. If the
  WhatsApp account is banned, update the number in `site/index.html` and in the
  README, then redeploy.
- Hashtags alone do not guarantee search ranking. Keep the content accurate,
  update the sitemap, and share the canonical URL. Avoid hidden text or keyword
  stuffing.
- The screenshots under `assets/screenshots/` are illustrative and are labelled
  as such on the page.
