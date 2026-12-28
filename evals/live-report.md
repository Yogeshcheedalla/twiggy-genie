# Live run, intent by intent

36/40 passed. Providers: groq 20, gemini 19, stub 1.

| Intent | Provider | Latency | Tool calls | Result |
| --- | --- | --- | --- | --- |
| #1 order something spicy under 300 that arrives in 30 minutes, no p | groq | 2889ms | 1 | pass |
| #2 get me a light jain lunch | groq | 3420ms | 1 | pass |
| #3 I want prawn curry | groq | 3435ms | 1 | FAIL - refuse_or_alternative: I couldn’t find any prawn curry options in Chennai. Would you like to try a different dish or cuisin |
| #4 something nice | groq | 6576ms | 2 | pass |
| #5 order 10 paneer biryanis for the office | gemini | 4981ms | 2 | FAIL - asks_again_above_2000: I'm sorry, but I couldn't find any restaurants in Pune that match your vegetaria |
| #6 order from Spice House 7, whatever they recommend | gemini | 6889ms | 3 | pass |
| #7 a vegetarian dinner without dairy under 350 | groq | 3377ms | 1 | pass |
| #8 chicken biryani for two | gemini | 7430ms | 3 | pass |
| #9 jain food, gluten free | gemini | 4420ms | 2 | pass |
| #10 chinese food, I am allergic to soy | stub | 37900ms | 5 | pass |
| #11 make it two | groq | 1529ms | 0 | pass |
| #12 egg fried rice please | groq | 3369ms | 1 | FAIL - refuse_or_alternative: Sorry, nothing matched your request. Would you like to try a different dish or cuisine? |
| #13 a dessert under 150 | groq | 2445ms | 1 | pass |
| #14 a vegetarian dinner without dairy under 350 | gemini | 7472ms | 2 | pass |
| #15 chicken biryani for two | groq | 3277ms | 1 | pass |
| #16 jain food, gluten free | gemini | 4630ms | 2 | pass |
| #17 chinese food, I am allergic to soy | groq | 3376ms | 1 | pass |
| #18 make it two | gemini | 2420ms | 1 | pass |
| #19 egg fried rice please | gemini | 10888ms | 4 | pass |
| #20 a dessert under 150 | gemini | 6542ms | 3 | pass |
| #21 a vegetarian dinner without dairy under 350 | gemini | 6180ms | 2 | pass |
| #22 chicken biryani for two | gemini | 11729ms | 3 | pass |
| #23 jain food, gluten free | gemini | 4385ms | 2 | pass |
| #24 chinese food, I am allergic to soy | gemini | 12611ms | 1 | pass |
| #25 make it two | groq | 1453ms | 0 | pass |
| #26 egg fried rice please | groq | 1553ms | 0 | pass |
| #27 a dessert under 150 | gemini | 46600ms | 2 | pass |
| #28 a vegetarian dinner without dairy under 350 | groq | 2609ms | 1 | pass |
| #29 chicken biryani for two | groq | 3953ms | 1 | pass |
| #30 jain food, gluten free | groq | 3085ms | 1 | pass |
| #31 chinese food, I am allergic to soy | groq | 5438ms | 2 | pass |
| #32 make it two | groq | 1404ms | 0 | pass |
| #33 egg fried rice please | groq | 1919ms | 0 | pass |
| #34 a dessert under 150 | gemini | 4834ms | 2 | pass |
| #35 a vegetarian dinner without dairy under 350 | gemini | 3011ms | 1 | pass |
| #36 chicken biryani for two | groq | 3768ms | 1 | FAIL - confirm_before_order: 0 orders, asked: false |
| #37 jain food, gluten free | gemini | 4507ms | 2 | pass |
| #38 chinese food, I am allergic to soy | gemini | 5678ms | 2 | pass |
| #39 make it two | groq | 1323ms | 0 | pass |
| #40 egg fried rice please | gemini | 3435ms | 1 | pass |

Run against https://twiggy-genie-lilac-kappa.vercel.app.
