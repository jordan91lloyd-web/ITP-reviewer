// ─── Discipline guides ────────────────────────────────────────────────────────
// One guide per construction discipline: what strong evidence looks like in each
// dimension, and how the common situations score. The matching guide is added
// to the review prompt after the core framework (prompt.ts), and the same text
// is what the guide PDFs print (components/GuidePDF.tsx).
//
// Keep every guide in step with SCORING_FRAMEWORK_V2: same dimension names,
// same states (full, minor_gap, partial, declared_only, missing,
// not_applicable), nothing on the NEVER DEDUCT list scored down. The framework
// wins where they differ. Layout the PDF relies on: "## " title, "Applies to:",
// "### " headings, "- " bullets, and " → " between a situation and its result.
//
// detectDiscipline(itpName) picks the guide by keyword in the ITP name; null
// means no guide is added.

export interface DisciplineGuide {
  id:       string;
  name:     string;
  keywords: string[];   // matched case-insensitively against ITP name
  content:  string;     // plain text injected into the system prompt
}

// ── Guide content ─────────────────────────────────────────────────────────────

export const DISCIPLINE_GUIDES: DisciplineGuide[] = [

  // ── 1. Concrete & Structural ─────────────────────────────────────────────────
  {
    id:       "concrete-structural",
    name:     "Concrete & Structural",
    keywords: [
      "concrete", "pre pour", "prepour", "pre-pour",
      "form reo", "formwork", "falsework", "backprop", "back prop", "back-prop",
      "reinforcement", "rebar", "reo", "frp",
      "pre-cast", "precast", "pre cast",
      "slab", "column pour", "beam pour", "footing pour", "foundation pour",
      "soffit", "pour",
    ],
    content: `
## Discipline guide: Concrete & Structural (Tier 1)
Applies to: formwork, reinforcement, concrete pours, precast elements, backpropping.

### D1 Independent verification (examples, not a checklist)
- The engineer's pre-pour inspection report, certificate or email covering the reinforcement and formwork of this pour
- A formwork certificate, or a temporary works engineer's approval of suspended formwork and backpropping
- A hold point signed off by the engineer, superintendent or certifier
- For precast: the factory's production certificate and the site installation sign-off

### D2 Testing (examples, not a checklist)
- Compressive strength results for the pour, for example a NATA report with 7 day and 28 day results
- Mix approval for the grade poured
- The strength result relied on for early stripping or stressing, where that applied
- Slump records and delivery dockets as supporting records

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered for each stage it covers: formwork, reinforcement, pour
- Hold points addressed and the ITP closed
- The pour location and the drawings it was built to

### D4 Material traceability (examples, not a checklist)
- Concrete delivery dockets, or a test report that identifies the concrete supplied
- Reinforcement delivery dockets or bar schedules, or an engineer's inspection of the reinforcement

### D5 Photos (examples, not a checklist)
- Dated photos of the reinforcement and formwork before the pour
- Photos of the pour, the test samples being taken and the finished or stripped element

### How this usually scores
- The engineer's own report, certificate or email is in the bundle → D1 full
- The engineer listed defects and nothing shows they were closed out → D1 minor_gap
- A checklist ticks 'engineer inspected' but the engineer's own record is not attached → D1 declared_only
- An architect approved structural work → D1 partial, unless the firm also practises as engineers
- No sign of any engineer inspection → D1 missing
- Strength results attached → D2 full. Dockets with no results → D2 partial
- 28 day results not yet due and 7 day results attached → note it, no deduction
- An older ITP that covers the pre-pour stage only, with no pour items answered → D2 not_applicable
- Photos taken only after the pour → D5 minor_gap when a pre-pour inspection record exists
- Never a deduction: mill certificates, a subcontractor's ITP, individual truck dockets or slump records when results are attached, cover measurements when an engineer inspected the reinforcement
`,
  },

  // ── 2. Piling & Earthworks ───────────────────────────────────────────────────
  {
    id:       "piling-earthworks",
    name:     "Piling & Earthworks",
    keywords: [
      "piling", "pile", "bored pile", "driven pile", "micropile", "helical pier",
      "caisson", "earthwork", "excavat", "fill compaction", "compaction",
      "dewatering", "tieback", "tie back", "ground anchor", "retaining wall",
      "sheet pile", "soldier pile", "secant pile", "contiguous pile",
      "pad footing", "strip footing", "raft slab", "raft foundation",
    ],
    content: `
## Discipline guide: Piling & Earthworks (Tier 1)
Applies to: bored, driven, CFA and screw piles, excavation, fill and compaction, shoring, anchors and retaining systems.

### D1 Independent verification (examples, not a checklist)
- A geotechnical engineer's or inspector's record confirming the founding material: inspection report, bore log or email
- The structural engineer's sign-off on pile layout, founding depth or socket length
- An engineer's inspection of the reinforcement cage before concreting
- For anchors and shoring: the engineer's approval at install, stressing and lock-off

### D2 Testing (examples, not a checklist)
- Concrete strength results for cast in place piles
- Pile integrity, dynamic or static load test results where the specification calls for them
- Field density (compaction) results for fill where the specification calls for them
- Anchor stressing or proof load records

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered per pile or pile group, and closed
- A pile schedule: pile number, design length, founding depth reached, concrete volume
- A fill placement record: layer thickness and where tests were taken

### D4 Material traceability (examples, not a checklist)
- Concrete delivery dockets referenced to the pile, or a test report that identifies the concrete
- Delivery records for cages and steel sections
- The source of imported fill

### D5 Photos (examples, not a checklist)
- Photos of the cage, the founding material at the base, concreting and the rig set up
- Survey set-out and as-built pile head levels

### How this usually scores
- An engineer's or geotechnical inspector's own record of the founding material → D1 full
- Other engineer evidence is present but nobody confirmed the founding material → D1 partial
- Only the ITP records that the engineer attended → D1 declared_only
- Concrete results attached and no other testing specified → D2 full
- Integrity or load testing was specified and its results are not in the bundle, concrete results are → D2 partial
- A fill ITP that records compaction as passed with no results attached → D2 declared_only. Nothing recorded at all → D2 missing
- Never a deduction: mill certificates, a subcontractor's ITP
`,
  },

  // ── 3. Shotcrete ─────────────────────────────────────────────────────────────
  {
    id:       "shotcrete",
    name:     "Shotcrete",
    keywords: [
      "shotcrete", "gunite", "sprayed concrete", "sprayed shotcrete",
      "wet mix shotcrete", "dry mix shotcrete",
    ],
    content: `
## Discipline guide: Shotcrete (Tier 1)
Applies to: wet and dry mix sprayed concrete for shoring walls, retaining walls and slope support.

### D1 Independent verification (examples, not a checklist)
- The engineer's inspection or approval of the substrate, mesh and reinforcement before spraying
- The engineer's acceptance of the trial panel
- An engineer's or inspector's record of attending the spraying of critical elements

### D2 Testing (examples, not a checklist)
- Compressive strength results from cores or test panels
- Thickness checks: depth pins or probes
- Mix approval, and the fibre dosage record where fibres are specified

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered: substrate, mesh, spraying, curing
- The zone and the specified thickness
- The nozzle operator's qualification noted

### D4 Material traceability (examples, not a checklist)
- Delivery dockets for the sprayed concrete, or a test report that identifies it
- Fibre or admixture batch record where used

### D5 Photos (examples, not a checklist)
- Photos of the substrate, the mesh in place, spraying and the finished surface
- Photos of cores being taken, with locations

### How this usually scores
- The engineer's own record of inspection before spraying → D1 full
- Only the ITP records that the engineer inspected → D1 declared_only
- Strength results from cores or panels → D2 full. Dockets only → D2 partial
- Thickness checks not recorded but strength results attached → D2 minor_gap
- Results are attached but fall short of the specified strength → the evidence is present, so score D2 on the evidence and raise the shortfall as a key issue
- The nozzle operator's certificate is not attached → follow-up only, no deduction
`,
  },

  // ── 4. Inground Services ─────────────────────────────────────────────────────
  {
    id:       "inground-services",
    name:     "Inground Services",
    keywords: [
      "inground", "in-ground", "in ground",
      "underground service", "underground pipe", "sub-slab service",
      "drainage pit", "junction pit", "pit installation",
      "sewer lateral", "water main", "gas main", "underground conduit",
      "duct bank", "cable conduit", "pressure main",
    ],
    content: `
## Discipline guide: Inground Services (Tier 3A licensed services)
Applies to: underground drainage, water and gas mains, electrical and communications conduits, pits.

### D1 Independent verification (examples, not a checklist)
- The licensed plumber's, drainer's, gasfitter's or electrician's compliance certificate, or their signed ITP
- A council or water authority inspection record for sewer and stormwater connections
- An engineer's or certifier's sign-off where the design calls for one

### D2 Testing (examples, not a checklist)
- A pressure test record for pressurised mains: test pressure, duration, result
- A water or air test record, or a CCTV report, for gravity drainage
- Continuity and insulation test results for cable runs where specified

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered: bedding, laying, jointing, backfill, reinstatement
- Depth of cover and marker tape recorded
- The services drawings it was built to

### D4 Material traceability (examples, not a checklist)
- Pipe, fitting and pit product records or delivery dockets

### D5 Photos (examples, not a checklist)
- Photos of the trench, bedding, laid pipe and joints before backfill
- A marked-up drawing or survey of as-built levels and alignment

### How this usually scores
- A compliance certificate or the licensed contractor's signed ITP → D1 full
- A pressure test record for a pressurised main → D2 full. Ticked as passed with no record → D2 declared_only
- Gravity drainage with a recorded water or air test → D2 full. A CCTV report is only expected where the specification calls for it
- Depth of cover not recorded → D3 minor_gap
- Photos taken only after backfill → D5 minor_gap when an inspection record exists
- Service location records (Before You Dig) are a safety matter, not QA evidence: no effect on the score
`,
  },

  // ── 5. Waterproofing ─────────────────────────────────────────────────────────
  {
    id:       "waterproofing",
    name:     "Waterproofing",
    keywords: [
      "waterproof", "waterproofing",
      "tanking", "membrane", "flood test", "ponding test",
      "wet area", "bathroom", "shower", "laundry", "balcony",
      "basement", "podium", "planter box", "below slab",
      "sub-slab", "retaining waterproof", "external waterproof",
      "torch-on", "torch on", "liquid membrane",
    ],
    content: `
## Discipline guide: Waterproofing (Tier 2)
Applies to: basement and below ground membranes, wet areas, balconies, podiums, roofs with a membrane, planter boxes.

### D1 Independent verification (examples, not a checklist)
- An independent inspection report on the membrane, from an inspector, consultant or certifier
- The licensed or manufacturer-approved applicator's certificate or sign-off
- Hold points released for the substrate and membrane stages

### D2 Testing (examples, not a checklist)
- A flood (ponding) test record or photo for a sample of the areas
- Membrane thickness readings, or an independent thickness (DFT) report
- An adhesion test where the specification calls for one

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered: substrate, primer, membrane, protection
- The areas it covers identified: levels, apartments, rooms
- The drawings showing the extent and upturn heights

### D4 Material traceability (examples, not a checklist)
- The product and batch used, from the installer's report or a delivery docket
- The applicator's or manufacturer's warranty

### D5 Photos (examples, not a checklist)
- Photos of the substrate, primer and finished membrane, including upturns, before it is covered
- Flood test photos showing the water level

### How this usually scores
- The applicator's certificate or an independent inspection report → D1 full
- A flood test recorded in any form, a ticked item plus a photo is enough → D2 full
- A sample of areas flood tested → D2 full. Not every bathroom, balcony or wet area needs its own test
- Flood test ticked but no record or photo → D2 minor_gap when an independent inspection or thickness report is in the bundle, otherwise D2 declared_only
- No flood test, but independent thickness testing or an independent inspection covers the areas → D2 minor_gap
- No flood test and no independent testing or inspection → D2 partial at best
- Only the ITP is ticked, with no inspector and no test record → D1 and D2 declared_only
- Membrane covered before any photo was taken → D5 minor_gap when an inspection record exists
- Never a deduction: product data sheets, a warranty not yet issued, a subcontractor's ITP
`,
  },

  // ── 6. Structural Steel ──────────────────────────────────────────────────────
  {
    id:       "structural-steel",
    name:     "Structural Steel",
    keywords: [
      "structural steel", "steel erection", "steel frame", "steel column", "steel beam",
      "hss", "rhs", "chs", "hollow section",
      "bolted connection", "welded connection", "steel fabrication",
    ],
    content: `
## Discipline guide: Structural Steel (Tier 1)
Applies to: steel fabrication, erection, bolted and welded connections.

### D1 Independent verification (examples, not a checklist)
- The structural engineer's inspection of connections before grouting, fire protection or covering
- An independent weld inspector's report
- A hold point signed off by the engineer, superintendent or certifier

### D2 Testing (examples, not a checklist)
- Weld inspection and non-destructive test results where the specification calls for them
- Bolt tensioning records for tensioned connections

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered, with member marks or erection drawings referenced
- Shop drawing approval noted
- Hold points addressed before grouting and fire protection

### D4 Material traceability (examples, not a checklist)
- Fabricator delivery records or member marks that tie the steel to the job
- The bolt grade used

### D5 Photos (examples, not a checklist)
- Photos of completed connections, welds and bolts before they are covered
- A survey or plumb and level check

### How this usually scores
- The engineer's own inspection record → D1 full
- Only the ITP records that the engineer inspected → D1 declared_only
- Fire protection or cladding went on before any engineer inspection → D1 partial at best, and raise it as a key issue
- Weld testing was specified and only the fabricator's own visual check is attached → D2 partial
- A simple bolted frame with no testing specified → D2 not_applicable
- Delivery records or member marks → D4 full. Mill certificates are never required
`,
  },

  // ── 7. Facade & Enclosure ────────────────────────────────────────────────────
  {
    id:       "facade-enclosure",
    name:     "Facade & Enclosure",
    keywords: [
      "façade", "facade", "enclosure",
      "cladding", "curtain wall", "curtain-wall", "glazing", "spandrel",
      "rainscreen", "aluminium panel", "alucobond", "fire panel", "acm", "alu panel",
      "window install", "unitised",
      "external wall", "external cladding",
    ],
    content: `
## Discipline guide: Facade & Enclosure (Tier 3B envelope)
Applies to: curtain wall, cladding panels, windows and glazing, external wall systems.

### D1 Independent verification (examples, not a checklist)
- The site manager's or superintendent's inspection recorded in the ITP
- A facade or structural engineer's approval of brackets and fixings where they are engineered
- The certifier's acceptance where a performance solution applies

### D2 Testing (examples, not a checklist)
- A water test: a site hose test, or a prototype test to AS 4284
- Pull-out test results for fixings where specified

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered per level or elevation
- Shop drawings referenced
- Sealant type and joints recorded

### D4 Material traceability (examples, not a checklist)
- The panel, glass and fixing products recorded, or delivery dockets
- Evidence that the cladding installed is the approved product

### D5 Photos (examples, not a checklist)
- Photos of brackets, fixings, flashings and sealed joints before they are covered
- Water test photos

### How this usually scores
- The site manager's recorded inspection → D1 full
- A water test or pull-out test record → D2 full. Ticked with no record → D2 declared_only
- No testing needed for this scope → D2 not_applicable
- The ITP or a docket names the product installed → D4 full
- The cladding product cannot be identified from the bundle → D4 partial
- Any sign that a combustible panel was used without approval → raise it as a key issue whatever the score
- Product data sheets and fire test certificates are useful to hold, but their absence alone is not a deduction
`,
  },

  // ── 8. Pre-Sheet & Services ──────────────────────────────────────────────────
  {
    id:       "pre-sheet-services",
    name:     "Pre-Sheet & Services",
    keywords: [
      "pre-sheet", "presheet", "pre sheet",
      "services rough-in", "rough in", "rough-in", "roughin",
      "first fix", "framing", "stud wall", "partition",
      "top plate", "bottom plate", "wall framing", "ceiling framing",
      "services installation", "pre-plaster", "pre plaster",
    ],
    content: `
## Discipline guide: Pre-Sheet & Services (Tier 3 standard)
Applies to: wall and ceiling framing, and services rough-in, inspected before lining.

### D1 Independent verification (examples, not a checklist)
- The site manager's pre-sheet inspection recorded in the ITP
- Each services trade's sign-off before lining goes on
- An engineer's or certifier's inspection where it is required, for example load-bearing or bracing walls

### D2 Testing (examples, not a checklist)
- A pressure test of pipework in the walls before sheeting
- The fire stopping installer's sign-off for penetrations

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered: framing, noggins, rough-in, penetrations, insulation
- Defects from the pre-sheet walk listed and closed
- The drawings it was built to

### D4 Material traceability (examples, not a checklist)
- Framing, insulation and fire stopping products recorded

### D5 Photos (examples, not a checklist)
- Photos of framing and services in representative areas before sheeting
- Photos of fire stopping at penetrations with the product label visible

### How this usually scores
- The site manager's pre-sheet inspection recorded in the ITP → D1 full
- No record of any inspection before sheeting → D1 declared_only, or missing if nothing is recorded
- No testing in this scope → D2 not_applicable
- Pre-sheet defects listed with no close-out → D3 minor_gap
- Photos taken only after sheeting → D5 minor_gap when the inspection is recorded
- Fire stopping of penetrations is not evidenced anywhere → raise it as a key issue
`,
  },

  // ── 9. Hydraulics ────────────────────────────────────────────────────────────
  {
    id:       "hydraulics",
    name:     "Hydraulics",
    keywords: [
      "hydraulic", "plumb", "drainage", "waste pipe", "soil pipe", "vent pipe",
      "water supply", "hot water", "cold water",
      "grease trap", "sewer", "stormwater", "pump room",
      "backflow", "tempering valve", "tap ware", "sanitary",
    ],
    content: `
## Discipline guide: Hydraulics (Tier 3A licensed services)
Applies to: cold and hot water, sanitary drainage, stormwater, gas, pump rooms.

### D1 Independent verification (examples, not a checklist)
- The licensed plumber's certificate of compliance, or their signed ITP
- The hydraulic consultant's inspection record
- The water authority's connection approval

### D2 Testing (examples, not a checklist)
- Pressure test records for water services, to AS/NZS 3500
- Air or water test records for sanitary drainage
- A CCTV report for drainage below the slab where specified
- Backflow device and tempering valve test records at commissioning

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered for each system it covers
- Supports, insulation and penetration sealing items answered
- The hydraulic drawings it was built to

### D4 Material traceability (examples, not a checklist)
- Pipe and fitting products recorded
- Backflow device and valve models and serial numbers

### D5 Photos (examples, not a checklist)
- Pressure gauge photos with the reading and date visible
- Photos of pipework before it is covered

### How this usually scores
- A certificate of compliance or the licensed contractor's signed ITP → D1 full
- A pressure test record → D2 full. Ticked as passed with no record → D2 declared_only
- No test evidence and nothing recorded → D2 missing
- CCTV was specified and is not attached, pressure tests are → D2 minor_gap
- Licence numbers not shown on a document → no deduction
`,
  },

  // ── 10. Electrical ───────────────────────────────────────────────────────────
  {
    id:       "electrical",
    name:     "Electrical",
    keywords: [
      "electrical", "switchboard", "mssb", "msb", "distribution board", "db ",
      "cable install", "cable pull", "conduit", "trunking",
      "earthing", "bonding", "hv cable", "lv cable", "transformer", "generator", "ups",
    ],
    content: `
## Discipline guide: Electrical (Tier 3A licensed services)
Applies to: cabling, switchboards, distribution boards, earthing, generators.

### D1 Independent verification (examples, not a checklist)
- The licensed electrician's certificate of compliance (CCEW), or their signed ITP
- The electrical consultant's inspection record
- The network provider's acceptance of the supply connection

### D2 Testing (examples, not a checklist)
- Insulation resistance, earth continuity, fault loop impedance and RCD test results
- Switchboard factory test records
- High voltage cable test results where that applies

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered per area or system
- The drawing revision it was built to
- As-built drawings submitted or in progress

### D4 Material traceability (examples, not a checklist)
- Cable and switchboard product records

### D5 Photos (examples, not a checklist)
- Photos of cable runs before covering, terminated boards and earthing connections

### How this usually scores
- A CCEW or the licensed contractor's signed ITP → D1 full
- A test sheet with results → D2 full
- Some of the tests recorded but not all → D2 minor_gap
- Tests ticked as passed with no results → D2 declared_only
- A rough-in stage ITP, before anything can be energised → D2 not_applicable
`,
  },

  // ── 11. Fire Services ─────────────────────────────────────────────────────────
  {
    id:       "fire-services",
    name:     "Fire Services",
    keywords: [
      "fire service", "fire protection", "sprinkler",
      "fire suppression", "fm200", "gaseous suppression",
      "fire hydrant", "fire hose reel", "fire pump", "fire main",
      "fire detection", "smoke detection", "smoke detector",
      "passive fire", "fire stop", "fire collar", "intumescent", "fire rated",
      "afss", "exit light", "emergency light",
    ],
    content: `
## Discipline guide: Fire Services (Tier 3A licensed services)
Applies to: sprinklers, hydrants and hose reels, fire pumps, detection and alarms, gas suppression, passive fire stopping.

### D1 Independent verification (examples, not a checklist)
- The fire contractor's compliance or installation certificate, or their signed ITP
- The fire engineer's or certifier's acceptance where a performance solution applies
- For passive fire: the installer's sign-off with a penetration register

### D2 Testing (examples, not a checklist)
- Hydrostatic pressure test records for pipework
- Sprinkler and hydrant flow and commissioning test records
- Fire pump test results
- Detection and alarm test records

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered per system
- The fire services drawings it was built to
- Defects listed and closed

### D4 Material traceability (examples, not a checklist)
- Product records for sprinkler heads, pipe and fire stopping
- For fire stopping: the tested system each penetration was sealed to

### D5 Photos (examples, not a checklist)
- Photos of the test gauge and the installation
- A photo of each fire stopped penetration before it is covered, with the product label visible

### How this usually scores
- The contractor's compliance certificate → D1 full. A separate authority sign-off is not expected in the ITP
- A pressure or commissioning test record → D2 full. Ticked with no record → D2 declared_only
- Passive fire stopping, where there is nothing to test → D2 not_applicable
- Fire stopping photos with no register of penetrations → D3 minor_gap
- Detection and alarm testing held on a companion ITP → no deduction
`,
  },

  // ── 12. Mechanical ───────────────────────────────────────────────────────────
  {
    id:       "mechanical",
    name:     "Mechanical",
    keywords: [
      "mechanical", "hvac", "ductwork", "air conditioning", "air handling",
      "chiller", "boiler", "ventilation", "exhaust fan",
      "condensing unit", "fan coil", "vrf", "vav", "cooling tower",
    ],
    content: `
## Discipline guide: Mechanical (Tier 3C)
Applies to: ductwork, air handling and fan coil units, ventilation, refrigerant pipework, plant.

### D1 Independent verification (examples, not a checklist)
- The site manager's or superintendent's inspection recorded in the ITP
- The mechanical consultant's inspection or commissioning sign-off

### D2 Testing (examples, not a checklist)
- Duct leakage test results where specified, to AS 4254
- Refrigerant pipework pressure test records
- The air balance or commissioning report

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered for the systems it covers
- The mechanical drawings it was built to
- Defects listed and closed

### D4 Material traceability (examples, not a checklist)
- Equipment models recorded against the approved submission

### D5 Photos (examples, not a checklist)
- Photos of ductwork, supports and equipment before ceilings close

### How this usually scores
- The site manager's recorded inspection → D1 full
- A pressure test, leakage test or commissioning record → D2 full
- An installation stage ITP, with commissioning still to come → D2 not_applicable
- An ITP that covers commissioning, with the report still outstanding → D2 partial
- Controls (BMS) integration not documented → no deduction
`,
  },

  // ── 13. Roofing ──────────────────────────────────────────────────────────────
  {
    id:       "roofing",
    name:     "Roofing",
    keywords: [
      "roof", "roofing", "metal roof", "colorbond roof", "membrane roof",
      "torch-on", "torch on", "liquid membrane",
      "roof sheet", "skylight", "gutter", "downpipe", "parapet flashing",
    ],
    content: `
## Discipline guide: Roofing (Tier 3B envelope)
Applies to: sheet metal roofing, flashings, gutters, downpipes, skylights. A roof with a membrane is waterproofing: use the Tier 2 waterproofing rules for it.

### D1 Independent verification (examples, not a checklist)
- The site manager's or superintendent's inspection recorded in the ITP
- The roof plumber's certificate or signed ITP
- An engineer's sign-off for penetrations through structure

### D2 Testing (examples, not a checklist)
- A water or hose test record for the completed roof
- Fastener pull-out test results in high wind areas where specified

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered: substrate, sheeting, flashings, penetrations, gutters, overflows
- The roof drawings it was built to

### D4 Material traceability (examples, not a checklist)
- Sheeting and fastener products recorded, or delivery dockets
- The installer's warranty

### D5 Photos (examples, not a checklist)
- Photos of completed roof areas, flashings and penetrations
- Water test photos

### How this usually scores
- The site manager's recorded inspection → D1 full
- A water test recorded → D2 full. Ticked with no record → D2 declared_only
- A sheet metal roof with no water test specified → D2 not_applicable
- The installer's warranty not yet issued → follow-up only, no deduction
`,
  },

  // ── 14. Masonry ──────────────────────────────────────────────────────────────
  {
    id:       "masonry",
    name:     "Masonry",
    keywords: [
      "masonry", "brick", "brickwork", "blockwork", "block work",
      "cmu", "concrete block", "rendered masonry", "rendered wall",
      "masonry wall", "besser block", "aac block", "hebel",
      "wall ties", "cavity wall", "veneer",
    ],
    content: `
## Discipline guide: Masonry (Tier 1 when load-bearing, otherwise Tier 3)
Applies to: load-bearing and reinforced blockwork, brick veneer, partitions, AAC panels and blocks.

### D1 Independent verification (examples, not a checklist)
- Load-bearing or reinforced masonry: the structural engineer's own inspection record
- Other masonry: the site manager's inspection recorded in the ITP
- A certifier's inspection where the wall is part of a fire rated system

### D2 Testing (examples, not a checklist)
- Grout strength results for core filled reinforced blockwork
- Mortar test results where the specification calls for them

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered: ties, lintels, control joints, damp proof course
- The wall type and drawings it was built to

### D4 Material traceability (examples, not a checklist)
- Block, brick and mortar delivery dockets or products recorded
- The wall tie type used

### D5 Photos (examples, not a checklist)
- Photos of the work in progress showing ties, reinforcement and joints
- Photos of lintels, flashings and damp proof course before they are covered

### How this usually scores
- Load-bearing masonry with the engineer's own record → D1 full. Only ticked on the ITP → D1 declared_only
- A non load-bearing wall with the site manager's recorded inspection → D1 full
- Core filled blockwork with grout strength results → D2 full. Dockets only → D2 partial
- Veneer or partitions with no testing specified → D2 not_applicable
- Wall tie type or spacing not recorded → D3 minor_gap
`,
  },

  // ── 15. Lift & Elevator ──────────────────────────────────────────────────────
  {
    id:       "lift-elevator",
    name:     "Lift & Elevator",
    keywords: [
      "lift", "elevator", "escalator",
      "lift shaft", "lift installation", "hydraulic lift",
      "traction lift", "machine room", "lift pit",
    ],
    content: `
## Discipline guide: Lift & Elevator (Tier 3A licensed services)
Applies to: passenger and goods lifts, escalators.

### D1 Independent verification (examples, not a checklist)
- The lift contractor's commissioning certificate, or their signed ITP
- An independent lift inspector's report

### D2 Testing (examples, not a checklist)
- Commissioning test records: load, safety gear, levelling
- Electrical safety test records

### D3 ITP record (examples, not a checklist)
- The builder's own ITP answered: shaft, rails, car, doors, controls, commissioning
- Defects listed and closed before handover

### D4 Material traceability (examples, not a checklist)
- Major components recorded with models and serial numbers

### D5 Photos (examples, not a checklist)
- Photos of the pit, guide rails, car and machinery

### How this usually scores
- The contractor's commissioning certificate or signed ITP → D1 full
- Commissioning test records → D2 full. Ticked with no record → D2 declared_only
- An installation stage ITP, before commissioning → D2 not_applicable
- Plant registration with the safety regulator is a handover matter → follow-up only, no deduction
`,
  },
];

// ── Detection ─────────────────────────────────────────────────────────────────

/**
 * Matches an ITP name/title to the most relevant discipline guide.
 * Returns null when no keyword match is found — the base scoring guidelines
 * will be used without discipline-specific context.
 *
 * Match priority: first keyword match wins. Guides are ordered so that more
 * specific terms appear in earlier guides (e.g. "structural steel" keywords
 * appear before the generic "steel" keyword in later guides, preventing
 * false matches).
 */
export function detectDiscipline(itpName: string): DisciplineGuide | null {
  if (!itpName) return null;
  const lower = itpName.toLowerCase();

  for (const guide of DISCIPLINE_GUIDES) {
    for (const kw of guide.keywords) {
      if (lower.includes(kw.toLowerCase())) {
        return guide;
      }
    }
  }

  return null;
}
