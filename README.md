# E-commerce Microservices Backend

A Node.js e-commerce backend split into three independently deployable services. Each service owns its own database. They sit behind an Nginx API gateway, talk to each other over gRPC, and the whole stack runs with Docker Compose.

## Architecture

```mermaid
flowchart LR
    C[Client] -->|HTTP :80| N[Nginx API gateway]

    N -->|/api/user| U[User service :3001]
    N -->|/api/product, /api/category| P[Product service :3002]
    N -->|/api/order| O[Order service :3003]

    U --> UDB[(MongoDB users)]
    U --> UR[(Redis cache)]
    P --> PDB[(MongoDB products)]
    O --> ODB[(MongoDB orders)]

    O -->|gRPC :50051<br/>GetProductById<br/>UpdateProductQuantity<br/>RestoreProductQuantity| P
```

| Service | Responsibility | Storage | Interfaces |
|---|---|---|---|
| **user-service** | Register, login (JWT), profile, addresses | MongoDB + Redis (profile cache) | REST, Swagger docs |
| **product-service** | Products, categories, stock | MongoDB | REST, Swagger docs, **gRPC server** |
| **order-service** | Order placement | MongoDB | REST, **gRPC client** |
| **nginx** | Single entry point, path-based routing | none | HTTP :80 |

## How an order is placed

The order service never touches the product database. It asks the product service over gRPC.

1. For each item, the order service calls **`GetProductById`** to get the real price. Prices sent by the client are ignored.
2. It calls **`UpdateProductQuantity`** to reserve stock. The product service checks and decrements stock in a **single atomic MongoDB update** (`findOneAndUpdate` with `stock >= quantity` and `$inc`), so two concurrent orders can't oversell the last unit.
3. If any item fails partway through (out of stock, product missing, product service down), the order service calls **`RestoreProductQuantity`** for every item it already reserved. This is a simple **saga with compensating actions**, used instead of a distributed transaction.
4. The order is saved with server-computed totals.

## Tech stack

Node.js · Express.js · gRPC (`@grpc/grpc-js`, Protocol Buffers) · MongoDB (Mongoose) · Redis (ioredis) · JWT · Joi validation · Helmet · Swagger · Nginx · Docker Compose

## Running locally

Requires Docker and Docker Compose.

```bash
git clone https://github.com/Jayasurya-T-Appu/Ecommerce_microservice_docker.git
cd Ecommerce_microservice_docker
cp .env.example .env        # then set a long random JWT_SECRET
docker compose up --build
```

Everything is reachable through the gateway at `http://localhost`:

| Path | Goes to |
|---|---|
| `/api/user/*` | user-service |
| `/api/product/*`, `/api/category/*` | product-service |
| `/api/order/*` | order-service |
| `/api/user-doc/` | user-service Swagger UI |
| `/api/product-doc/` | product-service Swagger UI |

## API overview

**User**: `POST /api/user/register`, `POST /api/user/login`, `GET /api/user/profile`, `PUT /api/user/me`, `POST/PUT/DELETE /api/user/address[/:addressId]` (all except register and login need `Authorization: Bearer <token>`)

**Product**: `GET/POST /api/product`, `GET/PUT/DELETE /api/product/:id`, and the same for `/api/category`

**Order**: `POST /api/order`

```json
{
  "userId": "665f1c...",
  "items": [{ "productId": "665f2a...", "quantity": 2 }],
  "shippingAddress": {
    "fullName": "Test User", "addressLine1": "1 Main St",
    "city": "Trivandrum", "state": "Kerala", "postalCode": "695001", "country": "India"
  }
}
```

## Project structure

```
.
├── docker-compose.yml
├── nginx/nginx.conf            # gateway routing
├── user-service/src/           # routes → controllers → services → models
├── product-service/src/        # + grpcServer.js, utils/proto/product.proto
└── order-service/src/          # + grpcClient.js, utils/proto/product.proto
```

## Known limitations and next steps

These are deliberate scope cuts, listed so the design tradeoffs are clear:

- **Order and product admin routes aren't authenticated yet.** The next step is to verify the user's JWT at the gateway or in each service, and take `userId` from the token instead of the request body.
- **gRPC runs without TLS** inside the private Docker network. Production would use mTLS.
- **Stock compensation is best effort.** If a restore call fails, it's logged. A message queue (outbox pattern) would make it reliable.
- **No automated tests or CI yet.** Jest + Supertest and GitHub Actions are planned.
- **Containers run in dev mode** (nodemon). A production image would use a multi-stage build and `npm start`.
