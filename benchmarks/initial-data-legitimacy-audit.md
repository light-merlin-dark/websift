# Initial Data-Legitimacy & Sanity Audit

**Blind-holdout guarantee:** WCXB `test/` HTML and ground-truth files read = **`0`**. Split overlap checked strictly via `metadata.json` and `dev/ground-truth/*.json`.

## 1. WCXB `dev` (CC-BY-4.0)

- **GT files on disk:** `1497` · **HTML files on disk:** `1497`
- **Metadata split counts:** `dev=1497`, `test=511`
- **Metadata `files` dict entries:** `dev=1358`, `test=511` (**139 dev GT files absent from `metadata.json`'s `files` map**)
- **Domain overlap (`metadata.json` dev vs test):** `39` ['accountingdepartment.com', 'aws.amazon.com', 'business.com', 'buy.glossier.com', 'consumerreports.org', 'cooking.stackexchange.com', 'developer.hashicorp.com', 'docs.ansible.com', 'docs.aws.amazon.com', 'docs.docker.com', 'docs.github.com', 'docs.stripe.com', 'empower.com', 'express.com', 'garmin.com', 'glossier.com', 'health.harvard.edu', 'humanscale.com', 'legacy.reactjs.org', 'logitech.com', 'markdenneyphotography.com', 'nytimes.com', 'oneuptime.com', 'oracle.com', 'outdoorgearlab.com', 'permies.com', 'postman.com', 'progressive.com', 'samsclub.com', 'samsung.com', 'superuser.com', 'thegoodtrade.com', 'theguardian.com', 'thespruceeats.com', 'topuniversities.com', 'typescriptlang.org', 'uclahealth.org', 'woodworkingtalk.com', 'wral.com']
- **Domain overlap (actual `dev/ground-truth` vs `metadata.json` test):** `154` ['accountingdepartment.com', 'acehardware.com', 'activeendeavors.com', 'andrewliptak.com', 'artistcraftsman.com', 'aws.amazon.com', 'beefound.agency', 'bigfuture.collegeboard.org', 'bigwalldecor.com', 'boardgamequest.com', 'boardgamersanonymous.com', 'brettlarkin.com', 'btod.com', 'business.com', 'buy.glossier.com', 'cctvcameraworld.com', 'charlestoncoffeeroasters.com', 'citizensbank.com', 'cloroxhomeappliances.com', 'clouddb.substack.com', 'club.target.com', 'consumerreports.org', 'containerstore.com', 'cooking.stackexchange.com', 'createandbabble.com', 'cybersaint.io', 'damiengwalter.com', 'developer.hashicorp.com', 'dickblick.com', 'diggs.pet', 'docs.ansible.com', 'docs.aws.amazon.com', 'docs.docker.com', 'docs.github.com', 'docs.stripe.com', 'drinco.com', 'drinkkoia.com', 'earth5r.org', 'ecomobl.com', 'empower.com', 'eneba.com', 'ergodirect.com', 'ergonomichome.com', 'eukanuba.com', 'everywomansmarathon.com', 'express.com', 'extension.umn.edu', 'facet.com', 'famousfootwear.com', 'fbfs.com', 'fdaudens.substack.com', 'fivebooks.com', 'forum.astronomy.com', 'gardenersedge.com', 'garmin.com', 'georgjensen.com', 'giro.com', 'global.bose.com', 'glossier.com', 'grafgrowers.com', 'grimdarkmagazine.com', 'health.com', 'health.harvard.edu', 'healthyforlifemeals.com', 'heatherhandmade.com', 'hike-summit.com', 'humanscale.com', 'irobot.com', 'johnsonfitness.com', 'kineticlabs.com', 'lafeeca.com', 'legacy.reactjs.org', 'lillieeatsandtells.com', 'logitech.com', 'lovingpetsproducts.com', 'lttlabs.com', 'lulus.com', 'maelstromdirect.com', 'markdenneyphotography.com', 'mattressnap.com', 'microsoft.com', 'mommywise.com', 'nashville-mdha.org', 'nathanbenaich.substack.com', 'nationwide.com', 'nintendo.com', 'nytimes.com', 'ocs.yale.edu', 'oldcrowsantiques.com', 'omventure.com', 'oneuptime.com', 'oracle.com', 'outdoorgearlab.com', 'outdoorsgeek.com', 'packhacker.com', 'permies.com', 'petticoatjunktion.com', 'pikenursery.com', 'pmc.ncbi.nlm.nih.gov', 'podenergy.com', 'postman.com', 'primermagazine.com', 'prismfitnessgroup.com', 'progressive.com', 'prosourcefit.com', 'publichealth.columbia.edu', 'reithandassociates.com', 'reolink.com', 'resumeandcareerservices.com', 'roadandtrack.com', 'roadrunnersports.com', 'runningwarehouse.com', 'samsclub.com', 'samsung.com', 'scottdavenportphoto.com', 'shop.americantourister.com', 'shopinthekitchen.com', 'simplybirkenstock.com', 'sleepnumber.com', 'softwaremill.com', 'soundstagexperience.com', 'startuplessonslearned.com', 'stauer.com', 'steamdeck.com', 'sumissura.com', 'superuser.com', 'surplusgiant.com', 'synergycustomfitness.com', 'takethemagicstep.com', 'texasmattressmakers.com', 'thegoodtrade.com', 'thegrangehallohio.com', 'theguardian.com', 'thehumansolution.com', 'thespruceeats.com', 'thewinesociety.com', 'tinyhousegiantjourney.com', 'topgear.com', 'topuniversities.com', 'tribelifting.com', 'typescriptlang.org', 'uchicagomedicine.org', 'uclahealth.org', 'uk.pcmag.com', 'uncagedergonomics.com', 'veros.com', 'viewsonic.com', 'vivint.com', 'wareable.com', 'woodworkingtalk.com', 'wral.com', 'xmarkfitness.com', 'yeti.com', 'yogorillamats.com']
- **Mean body token grounding in raw HTML:** `99.5%` (`<70%` count: `9`)
- **Mean title token grounding in raw HTML:** `99.7%`
- **Flags:** `{'enable_js_shell': 1, 'low_body_grounding_lt_70pct': 9, 'challenge_or_error_marker': 9, 'empty_gt': 21}`
- **Page types:** `{'article': 793, 'service': 165, 'listing': 99, 'forum': 113, 'product': 119, 'documentation': 91, 'collection': 117}`

### Flagged WCXB `dev` Samples (Challenge / Error / Low Grounding)

**Challenge / HTTP-error markers:**
- `0413` (article): `challenges.cloudflare.com` · title=`The best new typefaces for December 2025 | Creative Boom` · https://www.creativeboom.com/resources/the-best-new-typefaces-for-december-2025
- `0557` (forum): `challenges.cloudflare.com` · title=`'Types of Threads' - Flarum as a 'Discussion Engine'? - Flar` · https://discuss.flarum.org/d/2068-types-of-threads-flarum-as-a-discussion-engine
- `0608` (product): `challenges.cloudflare.com` · title=`Barbecue charbon Martinsen 1600 inox ⌀ 40 cm` · https://www.esprit-barbecue.fr/barbecue-charbon/8866-1600-martinsen.html
- `2970` (listing): `challenges.cloudflare.com` · title=`TechCrunch | Startup and Technology News` · https://techcrunch.com/
- `2985` (product): `challenges.cloudflare.com` · title=`Rode NT1 5th Generation Black – Thomann UK` · https://www.thomann.de/gb/rode_nt1_5th_generation_black.htm
- `3008` (collection): `challenges.cloudflare.com` · title=`Buy Microphones at Thomann – Thomann UK` · https://www.thomann.de/gb/microphones.html
- `4104` (article): `challenges.cloudflare.com` · title=`Small Business Cybersecurity Corner | NIST` · https://www.nist.gov/itl/smallbusinesscyber
- `4105` (article): `challenges.cloudflare.com` · title=`Small Business Guide: Cyber Security | National Cyber Securi` · https://www.ncsc.gov.uk/collection/small-business-guide
- `4430` (article): `challenges.cloudflare.com` · title=`7 Best Gaming Laptops Under $1,000 of 2026 - Reviewed` · https://www.reviewed.com/laptops/best-right-now/the-best-gaming-laptops-under-1000

**Low body grounding (`<70%`):**
- `0077` (listing): grounding=`61.9%`, gt_len=`1461` · https://www.skills.google/paths/17
- `0582` (product): grounding=`30.0%`, gt_len=`701` · https://shop.bombas.com/products/mens-quarter-socks
- `4145` (forum): grounding=`4.8%`, gt_len=`6599` · https://forum.astronomy.com/t/new-to-astronomy-best-first-telescope-recommendations/1555
- `4147` (forum): grounding=`3.6%`, gt_len=`12466` · https://community.home-assistant.io/t/start-making-my-home-smart-where-should-i-start/68911
- `4278` (forum): grounding=`1.4%`, gt_len=`3117` · https://forum.esk8.news/t/whats-your-range/3275
- `4314` (forum): grounding=`9.2%`, gt_len=`11432` · 
- `4470` (collection): grounding=`50.0%`, gt_len=`134` · https://www.nationalbusinessfurniture.com/t/mesh-office-chair?srsltid=AfmBOop6kxBM_Tcldqc8B_NzIDFwlV599loNEl2SZK8mH2ugO1m1ktPG
- `4607` (forum): grounding=`4.0%`, gt_len=`8179` · https://forum.freecodecamp.org/t/beginner-freelance-web-developer-questions/267765
- `4838` (forum): grounding=`5.6%`, gt_len=`5691` · https://community.clark.com/t/best-electric-toothbrush-which-one-is-really-worth-it/8251

## 2. AndyTheFactory `articles.json` (Apache-2.0)

- **Entries:** `424` · **Matched HTML:** `424` · **Unique domains:** `213`
- **Mean body token grounding:** `99.6%`
- **Flags:** `{'low_body_grounding_lt_70pct': 3}`

## 3. ScrapingHub `ground-truth.json` (MIT)

- **Entries:** `181` · **Matched HTML:** `181` · **Unique domains:** `126`
- **Mean body token grounding:** `100.0%`
- **Flags:** `{}`
