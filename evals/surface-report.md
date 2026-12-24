# Surface check against https://twiggy-genie-lilac-kappa.vercel.app

27/27 passed

| area | what | sent | what came back | result |
| --- | --- | --- | --- | --- |
| mcp | initialize | initialize | 200 twiggy-genie | pass |
| mcp | tools/list | tools/list | 8 tools: search_restaurants,get_menu,add_to_cart,view_cart,preview_order,place_order,track_order,cancel_order | pass |
| mcp | search_restaurants | {diet:veg, limit:3, min_price:100} | 3 rows | pass |
| mcp | search_restaurants min_price floor | same call | 272,115,272 | pass |
| mcp | get_menu | {restaurant_id:R085} | 25 dishes, 23 allowed | pass |
| mcp | add_to_cart | {dish_id:D2106, qty:1} | 1 | pass |
| mcp | view_cart | {} | 1 lines, total 387 | pass |
| mcp | preview_order | {} | confirmation cnf_1KAKATQE… | pass |
| mcp | place_order | {confirmation_id} | TW-RK0JJ | pass |
| mcp | place_order replay | same confirmation again | CONFIRMATION_USED | pass |
| mcp | track_order | {order_id:ord_1KAK…} | PLACED | pass |
| mcp | cancel_order | {order_id, reason} | CANCELLED | pass |
| mcp | cancel_order twice | same order again | ALREADY_CANCELLED | pass |
| mcp | place_order without confirmation | {} | MCP error -32602: Input validation error: Invalid arguments for tool place_order: Required at confirmation_id | pass |
| mcp | add_to_cart malformed payload | {qty:"two"} | MCP error -32602: Input validation error: Invalid arguments for tool add_to_cart: Expected number, received string at qt | pass |
| mcp | unknown tool | no_such_tool | MCP_ERROR | pass |
| mcp | missing token | tools/list without authorization | 401 | pass |
| mcp | bad token | Bearer garbage-token | 401 | pass |
| mcp | malformed JSON body | {"jsonrpc":"2.0", | 400 | pass |
| http | GET /healthz | - | 200 provider groq/openai/gpt-oss-20b | pass |
| http | GET /api/me without token | - | 401 | pass |
| http | POST /api/auth/login wrong password | veg@twiggy.test/wrong | 401 | pass |
| http | POST /api/auth/signup missing fields | {email only} | 400 | pass |
| http | POST /api/chat without token | hi | 401 | pass |
| http | POST /api/chat empty text | " " | 400 | pass |
| http | GET /api/restaurants?min_price=200 | min_price=200 | 272,272,228,228,272 | pass |
| http | GET /api/does-not-exist | - | 404 | pass |