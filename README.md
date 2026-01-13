# Image Scraper

Simple web app to extract images from a provided website URL and download them individually or as a ZIP with optional format conversion (PNG, JPG, JPEG, WEBP, SVG).

## Requirements
- Node.js 16+ (Windows, macOS, Linux)

## Install

```bash
npm install
```

## Run

```bash
npm start
```

Then open http://localhost:3000 in your browser.

## Notes
- Converting raster images to SVG is not supported.
- Some images hosted with anti-hotlinking or CORS restrictions may not display in the browser but can still be fetched by the server.
