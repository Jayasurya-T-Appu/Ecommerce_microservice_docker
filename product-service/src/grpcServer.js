const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const Product = require('./models/product.model');

const PROTO_PATH = __dirname + "/utils/proto/product.proto";
const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});
const grpcObject = grpc.loadPackageDefinition(packageDefinition).product;

const productService = {
    getProductById: async (call, callback) => {
        try {
            const product = await Product.findById(call.request.id);
            if (!product) {
                return callback({ code: grpc.status.NOT_FOUND, message: 'Product not found' });
            }
            callback(null, {
                id: product._id.toString(),
                name: product.name,
                price: product.price,
                stock: product.stock
            });
        } catch (error) {
            callback({ code: grpc.status.INTERNAL, message: error.message });
        }
    },

    // Atomic check-and-decrement: the stock condition and the $inc run as one
    // MongoDB operation, so two concurrent orders can never oversell the last unit.
    updateProductQuantity: async (call, callback) => {
        try {
            const { productId, quantity } = call.request;
            if (!Number.isInteger(quantity) || quantity <= 0) {
                return callback(null, { success: false, message: "Quantity must be a positive integer" });
            }

            const updated = await Product.findOneAndUpdate(
                { _id: productId, stock: { $gte: quantity } },
                { $inc: { stock: -quantity } },
                { new: true }
            );

            if (!updated) {
                const exists = await Product.exists({ _id: productId });
                return callback(null, {
                    success: false,
                    message: exists ? "Insufficient stock" : "Product not found"
                });
            }

            callback(null, { success: true, message: "Stock updated successfully" });
        } catch (error) {
            callback({ code: grpc.status.INTERNAL, message: error.message });
        }
    },

    // Compensating action used by the order service to roll back a reservation.
    restoreProductQuantity: async (call, callback) => {
        try {
            const { productId, quantity } = call.request;
            if (!Number.isInteger(quantity) || quantity <= 0) {
                return callback(null, { success: false, message: "Quantity must be a positive integer" });
            }

            const updated = await Product.findByIdAndUpdate(productId, { $inc: { stock: quantity } });
            if (!updated) return callback(null, { success: false, message: "Product not found" });

            callback(null, { success: true, message: "Stock restored" });
        } catch (error) {
            callback({ code: grpc.status.INTERNAL, message: error.message });
        }
    }
};

function startGRPCServer() {
    const server = new grpc.Server();
    server.addService(grpcObject.ProductService.service, productService);

    server.bindAsync('0.0.0.0:50051', grpc.ServerCredentials.createInsecure(), (err) => {
        if (err) {
            console.error('❌ gRPC server failed to start:', err);
            return;
        }
        console.log('🛰️ gRPC server running at 0.0.0.0:50051');
    });
}

module.exports = startGRPCServer;
