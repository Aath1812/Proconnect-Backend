/**
 * database.js
 *
 * Purpose: Establishes and exports the MongoDB connection.
 * Called once by both api_gateway.js and background_processor.js on startup.
 */

const mongoose = require("mongoose");
require("dotenv").config();

async function connectDB() {
  try {
    const mongoUri = process.env.MONGO_URI || process.env.MONGO_URL || process.env.DATABASE_URL;
    if (!mongoUri) {
      throw new Error("Missing MongoDB connection string. Set MONGO_URI or Railway's MONGO_URL.");
    }

    const conn = await mongoose.connect(mongoUri);
    console.log(`[Database] MongoDB Connected: ${conn.connection.host}`);
  } catch (err) {
    console.error(`[Database] Connection Error: ${err.message}`);
    process.exit(1);
  }
}

module.exports = connectDB;
