/**
 * Prijzen ophalen van Albert Heijn via hun zoekpagina.
 * Gebruikt de interne AH zoek-API die JSON teruggeeft.
 * Fallback: als de prijs niet gevonden wordt, geef null terug.
 */

const AH_SEARCH_URL = 'https://www.ah.nl/zoeken/api/products/search';

/**
 * Zoek de prijs van een ingrediënt bij Albert Heijn.
 * @param {string} query - Naam van het ingrediënt
 * @returns {Promise<{name: string, price: number|null, unit: string|null, link: string|null}>}
 */
async function fetchPrice(query) {
  try {
    const url = `${AH_SEARCH_URL}?query=${encodeURIComponent(query)}&size=1`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; ReceptenApp/1.0)',
        'Accept': 'application/json',
      },
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) return fallback(query);

    const data = await res.json();
    const products = data?.cards?.[0]?.products || data?.products || [];

    if (products.length === 0) return fallback(query);

    const product = products[0];
    return {
      name: product.title || query,
      price: product.priceBeforeBonus ?? product.currentPrice ?? product.price?.now ?? null,
      unit: product.unitSize || null,
      link: product.link ? `https://www.ah.nl${product.link}` : null,
    };
  } catch {
    return fallback(query);
  }
}

function fallback(query) {
  return { name: query, price: null, unit: null, link: null };
}

/**
 * Haal prijzen op voor een lijst ingrediënten.
 * @param {Array<{name: string, total_amount: number, unit: string}>} items
 * @returns {Promise<Array<{name: string, total_amount: number, unit: string, ah_name: string, ah_price: number|null, ah_unit: string|null, ah_link: string|null}>>}
 */
async function fetchPricesForList(items) {
  const results = await Promise.allSettled(
    items.map(async (item) => {
      const priceInfo = await fetchPrice(item.name);
      return {
        ...item,
        ah_name: priceInfo.name,
        ah_price: priceInfo.price,
        ah_unit: priceInfo.unit,
        ah_link: priceInfo.link,
      };
    })
  );

  return results.map((r, i) =>
    r.status === 'fulfilled'
      ? r.value
      : { ...items[i], ah_name: items[i].name, ah_price: null, ah_unit: null, ah_link: null }
  );
}

module.exports = { fetchPrice, fetchPricesForList };
