import type { UwRentsPortfolioItem } from '../../src/worker/adapters/uwrents';

export const UWRENTS_INDEX_FIXTURE: UwRentsPortfolioItem[] = [
  {
    id: 101,
    slug: '5030-19th-ave-ne-unit-a',
    link: 'https://uwrents.com/portfolio-items/5030-19th-ave-ne-unit-a/',
    modified: '2026-03-15T10:00:00',
    title: { rendered: '5030 19th Ave NE Unit A &#8211; 4BR House' },
    portfolio_category: [4],
  },
  {
    id: 102,
    slug: '4712-18th-ave-ne-quirky-typo',
    link: 'https://uwrents.com/portfolio-items/4712-18th-ave-ne-quirky-typo/',
    modified: '2026-03-16T12:00:00',
    title: { rendered: '4712 18th Ave NE - 5BR Duplex' },
    portfolio_category: [5],
  },
  {
    id: 103,
    slug: '4522-16th-ave-ne-leased',
    link: 'https://uwrents.com/portfolio-items/4522-16th-ave-ne-leased/',
    modified: '2026-03-10T08:00:00',
    title: { rendered: '4522 16th Ave NE - 3BR' },
    portfolio_category: [3],
  },
];

export const UWRENTS_DETAIL_NORMAL_HTML = `
<html><body>
  <h1>5030 19th Ave NE Unit A</h1>
  <div class="property-details">
    <p>Address: 5030 19th Ave NE Unit A, Seattle, WA 98105</p>
    <p>Monthly Rent: $4,200 /month</p>
    <p>Bedrooms: 4 | Bathrooms: 2 | 1,650 sq ft</p>
    <p>2026-2027 Available: Yes</p>
    <p>2027-2028 Available: No</p>
    <p>Walk to UW: 8 minutes. In-unit laundry, off-street parking available. No pets allowed.</p>
  </div>
</body></html>
`;

export const UWRENTS_DETAIL_QUIRKY_RENT_HTML = `
<html><body>
  <h1>4712 18th Ave NE</h1>
  <div class="property-details">
    <p>Address: 4712 18th Ave NE, Seattle, WA 98105</p>
    <p>Monthly Rent: $ -4 /month</p>
    <p>Bedrooms: 5 | Bathrooms: 2</p>
    <p>2026-2027 Available: Yes</p>
  </div>
</body></html>
`;

export const UWRENTS_DETAIL_UNAVAILABLE_HTML = `
<html><body>
  <h1>4522 16th Ave NE</h1>
  <div class="property-details">
    <p>Address: 4522 16th Ave NE, Seattle, WA 98105</p>
    <p>Monthly Rent: $3,150 /month</p>
    <p>2026-2027 Available: No</p>
    <p>2027-2028 Available: No</p>
  </div>
</body></html>
`;

export const APPFOLIO_ARBOREAL_HTML = `
<html><body>
  <script>
    window.googleMap = new GoogleMap({
      container: 'googlemap',
      markers: [
        {"latitude":47.6612,"longitude":-122.3135,"address":"4518 University Way NE #304, Seattle, WA 98105","rent_range":"$995","unit_specs":"Studio, 1 ba, 175 Sq. Ft.","listing_id":9001,"detail_page_url":"/listings/detail/9001"},
        {"latitude":47.6686,"longitude":-122.3847,"address":"5400 Ballard Ave NW, Seattle, WA 98107","rent_range":"$1,450","unit_specs":"Studio, 1 ba","listing_id":9002,"detail_page_url":"/listings/detail/9002"}
      ]
    });
  </script>
  <div class="listing-item result js-listing-item" id="listing_9001">
    <div class="listing-item__figure-container">
      <div class="listing-item__figure">
        <div class="listing-item__blurb js-listing-item-blurb">
          <div class="listing-item__blurb__left"><div class="listing-item__facts"></div></div>
        </div>
      </div>
    </div>
    <div class="listing-item__body">
      <h2 class="listing-item__title js-listing-title"><a class="js-link-to-detail" href="/listings/detail/9001">Strada aPodment Suites - Micro-Studio #304</a></h2>
      <span class="u-pad-rm js-listing-address">4518 University Way NE #304, Seattle, WA 98105</span>
      <dl>
        <div class="detail-box__item"><dt class="detail-box__label">RENT</dt><dd class="detail-box__value">$995</dd></div>
        <div class="detail-box__item"><dt class="detail-box__label">Square Feet</dt><dd class="detail-box__value">175</dd></div>
        <div class="detail-box__item"><dt class="detail-box__label">Bed / Bath</dt><dd class="detail-box__value">Studio / 1 ba</dd></div>
        <div class="detail-box__item"><dt class="detail-box__label">Available</dt><dd class="detail-box__value js-listing-available">NOW</dd></div>
      </dl>
      <p>Shared kitchen on each floor, utilities included, on-site laundry, cats ok, no dogs.</p>
    </div>
  </div>
  <div class="listing-item result js-listing-item" id="listing_9002">
    <div class="listing-item__body">
      <h2 class="listing-item__title js-listing-title"><a class="js-link-to-detail" href="/listings/detail/9002">Ballard Far Away Studio</a></h2>
      <span class="u-pad-rm js-listing-address">5400 Ballard Ave NW, Seattle, WA 98107</span>
      <dl>
        <dt class="detail-box__label">RENT</dt><dd class="detail-box__value">$1,450</dd>
        <dt class="detail-box__label">Bed / Bath</dt><dd class="detail-box__value">Studio / 1 ba</dd>
        <dt class="detail-box__label">Available</dt><dd class="detail-box__value">Sep 1, 2026</dd>
      </dl>
    </div>
  </div>
</body></html>
`;

export const ENTRATA_THEORY_LIVE_HTML = `
<html><body>
  <p>Pet-friendly community with in-unit laundry and Wi-Fi included.</p>
  <div class="portfolio-image post_id floor-plan-box no-fpo" data-id="802543">
    <a href="#unit_802543"><img alt="S1_floor_plan" /></a>
  </div>
  <div class="floor-details">
    <div class="floor-title heading-2">S1</div>
    <div class="unit-detail">
      <span class="bedroom-num"><div class="fp-bed-count">STUDIO</div></span>
      <span class="unit_price">
        <div class="fp-price-line primary-price"><span class="fp-price-label">Starting at</span> <span class="fp-price-value">$2,171*</span></div>
        <div class="fp-price-line secondary-price"><span class="fp-price-label">Base Rent:</span> <span class="fp-price-value">$2,149</span></div>
      </span>
    </div>
  </div>
  <div class="portfolio-image post_id floor-plan-box no-fpo" data-id="802599">
    <a href="#unit_802599"><img alt="D1_floor_plan" /></a>
  </div>
  <div class="floor-details">
    <div class="floor-title heading-2">D1</div>
    <div class="unit-detail">
      <span class="bedroom-num"><div class="fp-bed-count">4 BEDROOMS</div></span>
      <span class="unit_price">
        <div class="fp-price-line primary-price"><span class="fp-price-label">Starting at</span> <span class="fp-price-value">$1,249*</span></div>
        <div class="fp-price-line secondary-price"><span class="fp-price-label">Base Rent:</span> <span class="fp-price-value">$1,399</span></div>
      </span>
    </div>
  </div>
  <div id="unit_802543" class="floor-plan-popup">
    <div class="unit-status">NOW LEASING FOR FALL 2027</div>
    <div class="unit_sqft">385 sq ft · 1 Bath</div>
  </div>
  <div id="unit_802599" class="floor-plan-popup">
    <div class="unit_sqft">1,280 sq ft · 4 Bath</div>
  </div>
</body></html>
`;

export const ENTRATA_TRAILSIDE_LIVE_HTML = `
<html><body>
  <section class="content-image">
    <h2 class="heading color-secondary">S1</h2>
    <ul>
      <li>Studio 1 Bath</li>
      <li>Private Bedroom</li>
      <li>497 Sq. Ft.</li>
      <li>Starting at <del>$2,607</del> <strong><span>$2,524</span></strong></li>
    </ul>
    <a class="btn" href="https://trailsideapartment.prospectportal.com/apply/">Apply Now</a>
  </section>
  <section class="content-image">
    <h2 class="heading color-secondary">D2</h2>
    <ul>
      <li>4 Bed 4 Bath</li>
      <li>Private Bedroom</li>
      <li>1,310 Sq. Ft.</li>
      <li>Starting at <del>$1,499</del> <strong><span>$1,349</span></strong></li>
    </ul>
    <a class="btn" href="https://trailsideapartment.prospectportal.com/apply/">Apply Now</a>
  </section>
</body></html>
`;

export const JONAH_MURIELS_LIVE_JSONLD_HTML = `
<html><head>
  <script type="application/ld+json">
  {
    "@context": {"@vocab": "https://schema.org/", "jonah": "https://schema.jonahdigital.com/"},
    "@graph": [
      {
        "@type": ["ApartmentComplex", "LocalBusiness"],
        "name": "Muriel's Landing",
        "petsAllowed": true,
        "jonah:petPolicy": "We welcome dogs and cats up to 50 pounds."
      },
      {
        "@type": "CollectionPage",
        "mainEntity": {
          "@type": "ItemList",
          "itemListElement": [
            {
              "@type": "ListItem",
              "item": {
                "@type": "FloorPlan",
                "name": "MB1",
                "additionalType": "Studio",
                "numberOfBedrooms": 0,
                "numberOfBathroomsTotal": 1,
                "floorSize": {"value": 370},
                "numberOfAvailableAccommodationUnits": 2,
                "jonah:price": {"price": "1210"},
                "isPlanForApartment": [
                  {
                    "@type": "Apartment",
                    "@id": "https://murielslanding.com/floorplans/unit-aaa/#unit",
                    "name": "#514",
                    "url": "https://murielslanding.com/floorplans/unit-aaa/",
                    "additionalType": "Studio",
                    "numberOfBedrooms": 0,
                    "numberOfBathroomsTotal": 1,
                    "floorSize": {"value": 378},
                    "jonah:price": {"price": "1210"},
                    "jonah:availabilityStarts": "2026-10-19"
                  },
                  {
                    "@type": "Apartment",
                    "@id": "https://murielslanding.com/floorplans/unit-bbb/#unit",
                    "name": "#615",
                    "url": "https://murielslanding.com/floorplans/unit-bbb/",
                    "additionalType": "Studio",
                    "numberOfBedrooms": 0,
                    "numberOfBathroomsTotal": 1,
                    "floorSize": {"value": 378},
                    "jonah:price": {"price": "1210"},
                    "jonah:availabilityStarts": "2026-11-09"
                  }
                ]
              }
            },
            {
              "@type": "ListItem",
              "item": {
                "@type": "FloorPlan",
                "name": "MB2",
                "additionalType": "Studio",
                "numberOfBedrooms": 0,
                "numberOfAvailableAccommodationUnits": 0
              }
            }
          ]
        }
      }
    ]
  }
  </script>
</head><body></body></html>
`;

export const UWRENTS_ALL_PROPERTIES_HTML = `
<html><body>
  <div>
    <h3><a href="https://uwrents.com/portfolio-items/19th-a/">19th #A</a></h3>
    <p><span class="awb-dd-params">4</span>\u200b\u200b Bed • <span class="awb-dd-params">2</span> Bath • $<span class="awb-dd-params">4200</span>/month</p>
  </div>
  <div>
    <h3><a href="https://uwrents.com/portfolio-items/broken-typo/">18th Ave Typo</a></h3>
    <p><span class="awb-dd-params">5</span> Bed • <span class="awb-dd-params">2</span> Bath • $<span class="awb-dd-params"> -4</span>/month</p>
  </div>
</body></html>
`;

export const ENTRATA_THEORY_HTML = `
<html><body>
  <p>Pet-friendly community with in-unit laundry and Wi-Fi included.</p>
  <div class="floorplan-card" data-floorplan-id="studio-s1">
    <h3>S1 Studio</h3>
    <p>Studio | 1 Bath | 385 sq ft</p>
    <p>Starting at $1,695 /bed</p>
    <p>Available: Sep 1, 2026</p>
    <a href="/floor-plans/s1/">Apply Now</a>
  </div>
  <div class="floorplan-card" data-floorplan-id="4x4-d1">
    <h3>D1 4x4 Shared Suite</h3>
    <p>4 Bed | 4 Bath | 1,280 sq ft</p>
    <p>From $1,249 - $1,399</p>
    <p>Available: Sep 1, 2026</p>
    <a href="/floor-plans/d1/">Apply Now</a>
  </div>
  <div class="floorplan-card" data-floorplan-id="2x2-soldout">
    <h3>B2 2x2</h3>
    <p>2 Bed | 2 Bath | Sold Out</p>
    <p>From $1,550</p>
  </div>
</body></html>
`;

export const JONAH_THE_M_HTML = `
<html><head>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Apartment",
        "identifier": "m-studio-a",
        "name": "Urban Studio A1",
        "description": "Modern studio with in-unit laundry. Available Sep 1, 2026.",
        "numberOfBedrooms": 0,
        "numberOfBathroomsTotal": 1,
        "floorSize": { "minValue": 410, "maxValue": 435 },
        "offers": {
          "lowPrice": 1825,
          "highPrice": 1975,
          "availability": "https://schema.org/InStock",
          "url": "https://www.themseattle.com/floorplans/a1/"
        }
      },
      {
        "@type": "FloorPlan",
        "identifier": "m-1br-b1",
        "name": "1 Bedroom B1 (MFTE)",
        "description": "MFTE income-restricted 1 bedroom apartment.",
        "numberOfBedrooms": 1,
        "numberOfBathroomsTotal": 1,
        "floorSize": { "value": 580 },
        "offers": {
          "price": 1650,
          "availability": "https://schema.org/InStock",
          "url": "https://www.themseattle.com/floorplans/b1/"
        }
      },
      {
        "@type": "FloorPlan",
        "identifier": "m-2br-soldout",
        "name": "2 Bedroom Penthouse",
        "numberOfBedrooms": 2,
        "offers": {
          "price": 3800,
          "availability": "https://schema.org/OutOfStock"
        }
      }
    ]
  }
  </script>
</head><body><p>Cats and dogs welcome! Garage parking available.</p></body></html>
`;

export const TRIPALINK_NEXT_HTML = `
<html><body>
  <script id="__NEXT_DATA__" type="application/json">
  {
    "props": {
      "pageProps": {
        "apartments": [
          {
            "id": "50000032",
            "name": "Iris Apartments",
            "address": "4041 7th Ave NE, Seattle, WA 98105",
            "latitude": "47.6568732",
            "longitude": "-122.3211633",
            "minPrice": "799.0",
            "minOriginalPrice": "899.0",
            "coLiving": true,
            "availableStatus": 1,
            "minBd": 6,
            "maxBd": 6,
            "minBa": 3.5,
            "formattedAmenities": ["Walk To Campus", "Furnished", "In-Unit W/D"]
          },
          {
            "id": "10000244",
            "name": "U20 Apartments",
            "address": "4536 20th Ave NE, Seattle, WA 98105",
            "latitude": "47.662485",
            "longitude": "-122.306258",
            "minPrice": "1149.0",
            "minOriginalPrice": "1419.0",
            "coLiving": false,
            "availableStatus": 1,
            "minBd": 0,
            "maxBd": 0,
            "minBa": 1,
            "formattedAmenities": ["Walk To Campus", "Furnished"]
          },
          {
            "id": "tp-bellevue-far",
            "name": "Bellevue Co-Living",
            "address": "10500 NE 8th St, Bellevue, WA 98004",
            "latitude": "47.6174",
            "longitude": "-122.2006",
            "minPrice": "1350.0",
            "coLiving": true,
            "availableStatus": 1
          }
        ]
      }
    }
  }
  </script>
</body></html>
`;
