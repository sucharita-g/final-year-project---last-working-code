const express = require("express");
const { v4: uuidv4 } = require("uuid");
const { createClient } = require("redis");
const axios = require("axios");
const mongoose = require("mongoose");
const { testAllStations, getStations, getAllStations } = require("./api");

// MongoDB connection
mongoose
  .connect("mongodb://localhost:27017/metro")
  .then(() => console.log("MongoDB connected (payment service)"))
  .catch((err) => console.error("MongoDB connection error:", err));

// Express app
const app = express();
app.use(express.json());

// Redis client
const redisClient = createClient({ url: "redis://localhost:6379" });
redisClient.on("error", (err) => console.error("Redis Error:", err));

(async () => {
  try {
    await redisClient.connect();
    console.log("Redis connected");
  } catch (err) {
    console.error("Redis connection failed:", err);
  }
})();

// Mongoose schema for transactions
const transactionSchema = new mongoose.Schema({
  transactionId: { type: String, required: true, unique: true },
  amount: { type: Number, required: true },
  status: { type: String, default: "SUCCESS" },
  paymentMethod: { type: String, default: "UPI" },
  source: String,
  destination: String,
  persons: Number,
  createdAt: { type: Date, default: Date.now },
});

const Transaction = mongoose.model("Transaction", transactionSchema);

// Payment endpoint
app.post("/payment", async (req, res) => {
  try {
    const { bookingId, amount, source, destination, persons } = req.body;

    if (!bookingId) return res.status(400).json({ message: "bookingId is required" });
    if (!amount || isNaN(amount)) return res.status(400).json({ message: "Invalid amount" });

    const transactionId = uuidv4();

    const transaction = await Transaction.create({
      transactionId,
      amount,
      source,
      destination,
      persons,
      status: "SUCCESS",
    });

    if (redisClient.isOpen) {
      await redisClient.set(transactionId, JSON.stringify(transaction), { EX: 3600 });
    }

    // Notify booking service
    await axios.put(`http://localhost:3000/booking/confirm/${bookingId}`, {
      paymentId: transactionId,
    });

    res.json({ success: true, transactionId, amount });
  } catch (error) {
    console.error("Payment Error:", error);
    res.status(500).json({ message: "Payment failed" });
  }
});

// All possible routes endpoint
app.get("/allPossibleRoutes", async (req, res) => {
  try {
    const allRoutes = await testAllStations();
    res.json(allRoutes);
  } catch (error) {
    console.error("All routes error:", error);
    res.status(500).send("Failed to display all possible routes");
  }
});

// Start server
const Port = 4000;
app.listen(Port, () => console.log(`Server running at http://localhost:${Port}`));

