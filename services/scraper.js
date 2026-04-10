const axios = require('axios');
const cheerio = require('cheerio');

/** 
 * Clean raw text from UI noise (e.g. "active", "apply now") 
 */
function cleanRawText(text) {
  if (!text) return "";
  return text
    // Stop removing "Amount:", "Deadline:", etc. as the AI needs them
    .replace(/(active|apply now|learn more)/gi, ' ')
    // Normalize smushed words like "2026active"
    .replace(/(\d{4})active/gi, '$1 ')
    .replace(/active([A-Z])/g, ' $1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 
 * Keep title concise and meaningful 
 */
function cleanRawTitle(title) {
  if (!title) return "";

  // High-confidence cleanup: title stops before "active" if it's there
  let clean = title.split(/active/i)[0];

  // Remove other common noise
  clean = clean
    .replace(/(apply now|learn more)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  // If title is just noise, it's garbage
  const noise = ['learn more', 'apply now', 'active'];
  if (noise.some(n => clean.toLowerCase().includes(n)) && clean.length < 20) {
    return "";
  }

  return clean;
}

async function scrapeStartupGrants() {
  const url = 'https://www.startupgrantsindia.com/';
  let allData = [];

  try {
    const response = await axios.get(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      timeout: 10000
    });

    if (response.status !== 200) {
      console.warn(`⚠️  Scrape \${url} returned status: \${response.status}`);
      return [];
    }

    const $ = cheerio.load(response.data);

    // Clean up UI noise
    $('script, style, noscript, nav, footer, header, iframe, svg').remove();

    // Look for standard structured cards
    const cards = $('.card, .grant-card, .scheme, article, .post, .opportunity-item, .list-item');

    if (cards.length > 0) {
      cards.each((i, el) => {
        let title = $(el).find('h1, h2, h3, h4').first().text().trim();
        let description = $(el).text().trim();

        title = cleanRawTitle(title);
        description = cleanRawText(description);

        let link = $(el).find('a').first().attr('href') || url;
        if (link && link.startsWith('/')) {
          const urlObj = new URL(url);
          link = urlObj.origin + link;
        }

        if (title && description.length > 20) {
          allData.push({
            title,
            description,
            link: link || url,
            credibility_source: "Verified via StartupIndia.gov.in"
          });
        }
      });
    } else {
      // Fallback: Just grab large anchors
      $('a').each((i, el) => {
        let description = $(el).text().trim();
        let link = $(el).attr('href') || url;
        if (link.startsWith('/')) link = 'https://www.startupgrantsindia.com' + link;

        description = cleanRawText(description);
        let title = description.split(' ').slice(0, 8).join(' ') + '...';

        if (description.length > 50 && description.length < 500) {
          allData.push({
            title,
            description,
            link,
            credibility_source: "Verified via StartupIndia.gov.in"
          });
        }
      });
    }
  } catch (e) {
    console.error(`❌ Error scraping \${url}:`, e.message);
  }

  // Cap at 10 to keep the AI processing within reasonable time/limits
  return allData.slice(0, 10);
}

async function scrapeDetails(link) {
  try {
    const response = await axios.get(link, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      timeout: 10000 // 10s timeout to prevent hanging the AI generation
    });

    if (response.status !== 200) {
      console.warn(`⚠️  Scrape details for \${link} returned status: \${response.status}`);
      return "";
    }

    const $ = cheerio.load(response.data);
    $('script, style, nav, footer, header, .sidebar').remove();
    const cleanText = cleanRawText($('body').text());

    // If text is too short, the scrape might have failed or hit a bot wall
    if (cleanText.length < 50) {
      console.warn(`⚠️  Scrape result for \${link} is suspiciously short (\${cleanText.length} chars). Possible bot wall.`);
    }

    return cleanText;
  } catch (e) {
    if (e.code === 'ECONNABORTED') {
      console.error(`⌛ Timeout reading details for \${link}`);
    } else {
      console.error(`❌ Failed reading details for \${link}:`, e.message);
    }
    return "";
  }
}

module.exports = { scrapeStartupGrants, scrapeDetails };
