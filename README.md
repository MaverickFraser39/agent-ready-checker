# Is your site agent-ready? Checker by Wildcard

A free static web app that scores any public website from 0 to 100 on how ready it is for AI agents.

Live site: https://maverickfraser39.github.io/agent-ready-checker/

It checks robots.txt rules for AI crawlers, llms.txt, sitemap, schema.org structured data, meta and Open Graph tags, semantic HTML, page weight, and whether pricing and a next step are easy to find. Results can be shared by link or downloaded as an image.

The checker reads sites directly when they allow it. Otherwise it uses the public reader r.jina.ai, which receives only the public URL being checked. If that fails or reaches its rate limit, paste mode lets you score copied files. Only static HTML is analysed.

To run locally: `python3 -m http.server 8000`, then open http://localhost:8000/.

Made by [Wildcard](https://trywildcard.ai/).
