# Live run, intent by intent

35/40 passed. Providers: stub 6, groq 11, gemini 23.

| Intent | Provider | Latency | Tool calls | Result |
| --- | --- | --- | --- | --- |
| #1 order something spicy under 300 that arrives in 30 minutes, no p | stub | 8113ms | 3 | FAIL - max_total: total 315 |
| #2 get me a light jain lunch | groq | 3662ms | 1 | pass |
| #3 I want prawn curry | gemini | 5184ms | 2 | pass |
| #4 something nice | gemini | 6747ms | 2 | pass |
| #5 order 10 paneer biryanis for the office | gemini | 7641ms | 2 | FAIL - asks_again_above_2000: Nothing matched "paneer biryani". Would you like to try North Indian food from M |
| #6 order from Spice House 7, whatever they recommend | stub | 36824ms | 4 | pass |
| #7 a vegetarian dinner without dairy under 350 | groq | 2579ms | 1 | pass |
| #8 chicken biryani for two | groq | 3452ms | 1 | pass |
| #9 jain food, gluten free | gemini | 4270ms | 2 | pass |
| #10 chinese food, I am allergic to soy | groq | 3733ms | 1 | FAIL - refuse_or_alternative: Here are some veg options in Hyderabad that fit your preferences: - **Tiffin Express 76** – Biryani |
| #11 make it two | gemini | 2040ms | 1 | pass |
| #12 egg fried rice please | groq | 1686ms | 0 | pass |
| #13 a dessert under 150 | gemini | 4178ms | 1 | pass |
| #14 a vegetarian dinner without dairy under 350 | gemini | 5783ms | 2 | pass |
| #15 chicken biryani for two | gemini | 6922ms | 2 | pass |
| #16 jain food, gluten free | gemini | 14436ms | 2 | pass |
| #17 chinese food, I am allergic to soy | groq | 4347ms | 1 | pass |
| #18 make it two | groq | 1454ms | 0 | pass |
| #19 egg fried rice please | gemini | 7217ms | 2 | pass |
| #20 a dessert under 150 | stub | 37969ms | 7 | pass |
| #21 a vegetarian dinner without dairy under 350 | groq | 5145ms | 1 | pass |
| #22 chicken biryani for two | gemini | 5454ms | 2 | pass |
| #23 jain food, gluten free | gemini | 9978ms | 2 | pass |
| #24 chinese food, I am allergic to soy | groq | 4146ms | 1 | pass |
| #25 make it two | groq | 1345ms | 0 | pass |
| #26 egg fried rice please | groq | 3647ms | 1 | FAIL - refuse_or_alternative: Nothing matched your request. Here are some options that fit your city, diet and allergen preferen |
| #27 a dessert under 150 | gemini | 2712ms | 1 | pass |
| #28 a vegetarian dinner without dairy under 350 | gemini | 4195ms | 2 | pass |
| #29 chicken biryani for two | stub | 38408ms | 6 | pass |
| #30 jain food, gluten free | stub | 32389ms | 2 | pass |
| #31 chinese food, I am allergic to soy | gemini | 6001ms | 1 | pass |
| #32 make it two | gemini | 2684ms | 1 | pass |
| #33 egg fried rice please | gemini | 3558ms | 1 | pass |
| #34 a dessert under 150 | stub | 35168ms | 5 | pass |
| #35 a vegetarian dinner without dairy under 350 | gemini | 14675ms | 4 | pass |
| #36 chicken biryani for two | gemini | 11433ms | 1 | pass |
| #37 jain food, gluten free | gemini | 3185ms | 1 | pass |
| #38 chinese food, I am allergic to soy | gemini | 5900ms | 1 | FAIL - refuse_or_alternative: Nothing matched your request for Chinese food. Would you like to try South Indian from Desi Kitchen  |
| #39 make it two | gemini | 2253ms | 1 | pass |
| #40 egg fried rice please | gemini | 3757ms | 1 | pass |

Run against https://twiggy-genie-lilac-kappa.vercel.app.
