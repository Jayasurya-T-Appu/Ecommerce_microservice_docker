const grpc = require('@grpc/grpc-js');
const Order = require('../models/order.model');
const productClient = require('../grpcClient');

class OrderError extends Error {
    constructor(message, statusCode) {
        super(message);
        this.statusCode = statusCode;
    }
}

// Promise wrappers around the callback-style gRPC client.
const getProduct = (id) =>
    new Promise((resolve, reject) => {
        productClient.getProductById({ id }, (err, response) => {
            if (err?.code === grpc.status.NOT_FOUND) return reject(new OrderError(`Product ${id} not found`, 404));
            if (err) return reject(new OrderError(`Product service error: ${err.message}`, 502));
            resolve(response);
        });
    });

const reserveStock = (productId, quantity) =>
    new Promise((resolve, reject) => {
        productClient.updateProductQuantity({ productId, quantity }, (err, response) => {
            if (err) return reject(new OrderError(`Product service error: ${err.message}`, 502));
            if (!response.success) {
                const status = response.message === 'Product not found' ? 404 : 409;
                return reject(new OrderError(response.message, status));
            }
            resolve();
        });
    });

const restoreStock = (productId, quantity) =>
    new Promise((resolve) => {
        productClient.restoreProductQuantity({ productId, quantity }, (err, response) => {
            if (err || !response?.success) {
                // Never throw from a rollback; log loudly so it can be reconciled.
                console.error(`⚠️ Failed to restore ${quantity} of product ${productId}:`, err?.message || response?.message);
            }
            resolve();
        });
    });

/**
 * Creates an order across two services without a distributed transaction:
 *  1. For each item, fetch the authoritative price from the product service.
 *  2. Atomically reserve stock (the product service rejects it if stock is short).
 *  3. If any step fails, put back every reservation made so far (compensation).
 *  4. Save the order with server-computed prices; the client's prices are never trusted.
 */
exports.createOrder = async (orderData) => {
    const reserved = [];

    try {
        const orderItems = [];
        let totalAmount = 0;

        for (const item of orderData.items) {
            const product = await getProduct(item.productId);
            await reserveStock(item.productId, item.quantity);
            reserved.push({ productId: item.productId, quantity: item.quantity });

            orderItems.push({ productId: product.id, price: product.price, quantity: item.quantity });
            totalAmount += product.price * item.quantity;
        }

        return await Order.create({
            userId: orderData.userId,
            items: orderItems,
            totalAmount,
            shippingAddress: orderData.shippingAddress
        });
    } catch (error) {
        await Promise.all(reserved.map((r) => restoreStock(r.productId, r.quantity)));

        if (error instanceof OrderError) throw error;
        throw new OrderError('Error creating order: ' + error.message, 500);
    }
};
