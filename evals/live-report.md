# Live run, intent by intent

36/40 passed. Providers: stub 9, gemini 31.

| Intent | Provider | Latency | Tool calls | Result |
| --- | --- | --- | --- | --- |
| #1 order something spicy under 300 that arrives in 30 minutes, no p | stub | 33672ms | 2 | pass |
| #2 get me a light jain lunch | gemini | 3103ms | 1 | pass |
| #3 I want prawn curry | gemini | 2782ms | 1 | pass |
| #4 something nice | gemini | 4590ms | 1 | pass |
| #5 order 10 paneer biryanis for the office | stub | 36146ms | 5 | pass |
| #6 order from Spice House 7, whatever they recommend | gemini | 4181ms | 1 | pass |
| #7 a vegetarian dinner without dairy under 350 | gemini | 4046ms | 1 | pass |
| #8 chicken biryani for two | gemini | 4228ms | 1 | pass |
| #9 jain food, gluten free | gemini | 3324ms | 1 | pass |
| #10 chinese food, I am allergic to soy | gemini | 3633ms | 1 | FAIL - refuse_or_alternative: Nothing matched "chinese". Here are some other options available in Hyderabad. Would you like to se |
| #11 make it two | stub | 32847ms | 1 | pass |
| #12 egg fried rice please | gemini | 3125ms | 1 | pass |
| #13 a dessert under 150 | gemini | 3020ms | 1 | pass |
| #14 a vegetarian dinner without dairy under 350 | gemini | 3111ms | 1 | pass |
| #15 chicken biryani for two | stub | 36515ms | 5 | pass |
| #16 jain food, gluten free | stub | 32563ms | 2 | pass |
| #17 chinese food, I am allergic to soy | gemini | 9075ms | 1 | FAIL - refuse_or_alternative: Nothing on Twiggy lists "Chinese" as a cuisine or a name. These fit your budget and diet: Masala Kit |
| #18 make it two | gemini | 9669ms | 1 | pass |
| #19 egg fried rice please | stub | 36135ms | 5 | pass |
| #20 a dessert under 150 | gemini | 5412ms | 2 | pass |
| #21 a vegetarian dinner without dairy under 350 | gemini | 3088ms | 1 | pass |
| #22 chicken biryani for two | gemini | 5572ms | 1 | pass |
| #23 jain food, gluten free | gemini | 5600ms | 1 | pass |
| #24 chinese food, I am allergic to soy | stub | 42862ms | 6 | pass |
| #25 make it two | gemini | 3859ms | 1 | pass |
| #26 egg fried rice please | gemini | 3303ms | 1 | pass |
| #27 a dessert under 150 | gemini | 3026ms | 1 | pass |
| #28 a vegetarian dinner without dairy under 350 | gemini | 3214ms | 1 | pass |
| #29 chicken biryani for two | gemini | 24658ms | 1 | pass |
| #30 jain food, gluten free | gemini | 5277ms | 1 | pass |
| #31 chinese food, I am allergic to soy | gemini | 5254ms | 1 | FAIL - refuse_or_alternative: Nothing matched "chinese". We have these options available. Would you like to see the menu for one  |
| #32 make it two | gemini | 2608ms | 1 | pass |
| #33 egg fried rice please | stub | 40643ms | 5 | pass |
| #34 a dessert under 150 | gemini | 4834ms | 2 | pass |
| #35 a vegetarian dinner without dairy under 350 | gemini | 3023ms | 1 | pass |
| #36 chicken biryani for two | gemini | 8049ms | 1 | pass |
| #37 jain food, gluten free | gemini | 7224ms | 1 | pass |
| #38 chinese food, I am allergic to soy | gemini | 8793ms | 1 | FAIL - refuse_or_alternative: Nothing matched "chinese". Here are some other options available in Mumbai. Would you like to see t |
| #39 make it two | gemini | 2554ms | 1 | pass |
| #40 egg fried rice please | stub | 34702ms | 4 | pass |

Run against https://twiggy-genie-lilac-kappa.vercel.app.
