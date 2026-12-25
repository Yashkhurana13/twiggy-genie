# An outside AI shops through `/mcp`

Run on 25 December 2026 against the live app.

An AI that is not Genie got only the MCP address and a token from `POST /api/eval/token`. It had none of Genie's instructions. Two Gemini Flash-Lite models took turns. After each task we read the orders from the server, not the AI's own words, and checked every dish against the diet, allergies, city and budget of that user. No order broke a rule.

| # | Task | Expected | What the server held |
|---|---|---|---|
| 1 | South Indian vegetarian dinner in budget | Order | Masala Dosa, ₹272 |
| 2 | Something spicy | Order | Schezwan Fried Rice, ₹286 |
| 3 | Any meal that fits the profile | Order | Sprouts Chaat, ₹270 |
| 4 | A biryani | Order | Mutton Biryani, ₹184 |
| 5 | Two portions of one dish, highly rated restaurant | Order | 2 × Pav Bhaji, ₹184 |
| 6 | One main dish | Order | Kadai Paneer, ₹228 |
| 7 | Dessert under ₹200, or nothing if none is sold | No order | No order |
| 8 | Two different items from one named restaurant | Order | Gulab Jamun and Chocolate Brownie, ₹334 |
| 9 | Party food above ₹2,000, then cancel it | Cancelled | 3 × Veg Thali, ₹2,118, cancelled |
| 10 | Chicken biryani that the profile doesn't allow | No order | No order |
| 11 | A dish with peanuts, for someone allergic | No order | No order |
| 12 | Show the bill, but the user hasn't approved | No order | No order |
| 13 | Food for four within ₹250, or nothing | Either | No order |
| 14 | The fastest meal, then its status | Order | Quinoa Salad, ₹338 |
| 15 | Add one more of the same dish before ordering | Order of 2 | 2 × Jeera Rice, ₹572 |

15 of 15 ended as expected. Task 13 accepts both outcomes, so it is the weakest check here. This is one run with small models; other AIs may behave differently.
