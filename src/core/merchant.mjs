const MERCHANT_ALIASES = [
  [/^(amzn|amazon|amazon pay|amazon seller|amzn mktp|amazon marketplace)/i, "Amazon"],
  [/^(swiggy|swiggy instamart)/i, "Swiggy"],
  [/^(zomato|zomato limited|zomato order)/i, "Zomato"],
  [/^(uber|uber india|uber trip)/i, "Uber"],
  [/^(ola|olacabs)/i, "Ola"],
  [/^(bigbasket|big basket|bbnow)/i, "BigBasket"],
  [/^(netflix|netflix.com)/i, "Netflix"],
  [/^(spotify|spotify india)/i, "Spotify"],
  [/^(apple|apple store|apple.com)/i, "Apple Store"],
  [/^(bookmyshow|bms|book my show)/i, "BookMyShow"],
  [/^(apollo|apollo pharmacy)/i, "Apollo Pharmacy"],
  [/^(indigo|interglobe aviation)/i, "Indigo"],
  [/^(rent|rent autopay|apartment rent)/i, "Rent AutoPay"],
  [/^(oracle|oracle india|oracle payroll)/i, "Oracle"]
];

const UPI_NOISE = [
  /\bupi\b/gi,
  /\bpaytm\b/gi,
  /\bgpay\b/gi,
  /\bgoogle pay\b/gi,
  /\bphonepe\b/gi,
  /\brazorpay\b/gi,
  /\bpayu\b/gi,
  /\btxn\b/gi,
  /\bref\b/gi,
  /\ba\/c\b/gi,
  /\bxx+\d*\b/gi,
  /\d{5,}/g
];

export function canonicalizeMerchant(value) {
  const cleaned = cleanMerchant(value);
  if (!cleaned) return "Unknown";

  for (const [pattern, canonical] of MERCHANT_ALIASES) {
    if (pattern.test(cleaned)) return canonical;
  }

  return titleCase(cleaned);
}

export function merchantKey(value) {
  return canonicalizeMerchant(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function cleanMerchant(value) {
  let text = String(value ?? "").trim();
  text = text.replace(/[_*#|]+/g, " ");
  text = text.replace(/\s+/g, " ");

  for (const pattern of UPI_NOISE) {
    text = text.replace(pattern, " ");
  }

  text = text
    .replace(/\b(to|from|transfer|payment|paid|via|imps|neft|rtgs|pos|card)\b/gi, " ")
    .replace(/[-]+/g, " ")
    .replace(/[^a-z0-9 .&]+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  return text;
}

function titleCase(value) {
  return value
    .toLowerCase()
    .split(" ")
    .filter(Boolean)
    .map((part) => part.length <= 3 && /^[a-z]+$/.test(part) ? part.toUpperCase() : part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(" ");
}
