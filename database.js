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
    const conn = await mongoose.connect(process.env.MONGO_URI);
    console.log(`[Database] MongoDB Connected: ${conn.connection.host}`);
  } catch (err) {
    console.error(`[Database] Connection Error: ${err.message}`);
    process.exit(1);
  }
}

module.exports = connectDB;
