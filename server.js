//importing the required libraries

// import the express library
const express = require("express");

// importing the uuid library for generating unique ID's for booking endpoint
const { v4: uuidv4 } = require("uuid");

// importing the unique qr code for each payment and booking ticket
const QRCode = require("qrcode");

// mongodb connection, importing the mongoose library to interact with database
const mongoose = require("mongoose");
//loading the environment variables from .env
require("dotenv").config();
const connectDB = require("./src/config/db");

// app setup
// creating the express application
// This is the main entry point for the server application
const app = express();

// middleware to parse the json request bodies - booking endpoint
app.use(express.json());

// defining the port number.It sets up the server to listen on a specified port and defines a simple route
const port = 3000;

// Booking Schema for the booking endpoint
const bookingSchema = new mongoose.Schema({
  bookingId: { type: String, required: true, unique: true },
  source: String,
  destination: String,
  persons: Number,
  fare: Number,
  status: {
    type: String,
    enum: ["PENDING", "CONFIRMED", "CANCELLED"],
    default: "PENDING",
  },
  paymentId: String,
  createdAt: { type: Date, default: Date.now },
});

const Booking = mongoose.model("Bookings", bookingSchema);

// Station Schema loaded from the station collection
const Station = mongoose.model(
  "stations",
  new mongoose.Schema({
    name: String,
    code: String,
    line: String,
    neighbours: [String],
  }),
);


// finding the source and destination using the bfs
const findPathBFS = (stationsMap, source, destination) => {
  const queue = [[source]];
  const visited = new Set();

  while (queue.length) {
    const path = queue.shift();
    const node = path[path.length - 1];

    if (node === destination) return path;

    if (!visited.has(node)) {
      visited.add(node);

      const neighbours = stationsMap[node]?.neighbours || [];
      for (const n of neighbours) {
        queue.push([...path, n]);
      }
    }
  }
  return null;
};



// Fetching all the station names and codes and routes
app.get("/name", async (req, res) => {
  try {
    res.json(await Station.find({}));
  } catch {
    res.status(500).send("Failed to fetch stations");
  }
});

// Filtering stations names based on the keywords for example: bms for bommasandra 
app.get("/filter", async (req, res) => {
  try {
    const search = (req.query.search || "").trim();
    if (!search) {
      return res.status(400).json({ message: "Search query required" });
    }

    const stations = await Station.find({
      $or: [
        { code: search.toUpperCase() },
        { name: { $regex: search, $options: "i" } },
      ],
    });

    res.json(stations);
  } catch {
    res.status(500).json({ message: "Failed to filter stations" });
  }
});



// creating the stations endpoint to get the route between the source and destination regardless of line and for all interchanges using the graph method  

app.get("/stations", async (req, res) => {
  try {
    const { source, destination } = req.query;

    if (!source || !destination) {
      return res.status(400).json({
        message: "Source and destination required"
      });
    }

    const sourceCode = source.trim().toUpperCase();
    const destinationCode = destination.trim().toUpperCase();

    const stations = await Station.find();

    // Build graph: ONE node per station code
    const stationMap = {};

    stations.forEach(s => {
      const code = s.code.trim().toUpperCase();

      if (!stationMap[code]) {
        stationMap[code] = {
          code,
          name: s.name,
          lines: new Set(),
          neighbours: new Set()
        };
      }

      // collect all lines for interchange stations
      stationMap[code].lines.add(s.line);

      // collect neighbours (raw, will validate later)
      if (Array.isArray(s.neighbours)) {
        s.neighbours.forEach(n => {
          if (n) {
            stationMap[code].neighbours.add(n.trim().toUpperCase());
          }
        });
      }
    });

    // Validate source & destination
    if (!stationMap[sourceCode] || !stationMap[destinationCode]) {
      return res.status(400).json({
        message: "Invalid station code"
      });
    }

    // BFS (defensive traversal)
    const queue = [[sourceCode]];
    const visited = new Set([sourceCode]);

    while (queue.length > 0) {
      const path = queue.shift();
      const current = path[path.length - 1];

      if (current === destinationCode) {
        return res.json({
          route: path,
          stations: path.map(code => ({
            code,
            name: stationMap[code].name,
            lines: [...stationMap[code].lines]
          }))
        });
      }

      for (const neighbour of stationMap[current].neighbours) {

        // condition
        if (!stationMap[neighbour]) continue;

        if (!visited.has(neighbour)) {
          visited.add(neighbour);
          queue.push([...path, neighbour]);
        }
      }
    }

    res.status(404).json({
      message: "No route found"
    });

  } catch (error) {
    console.error("Stations API error:", error);
    res.status(500).json({
      message: "Server error"
    });
  }
});


// creating the the /station/fare endpoint to  calculate the fare, surcharges and discounts 

/*
app.get("/stations/fare", async (req, res) => {
  try {
    const source = (req.query.source || "").trim().toUpperCase();
    const destination = (req.query.destination || "").trim().toUpperCase();
    const persons = parseInt(req.query.persons) || 1;

    if (!source || !destination) {
      return res.status(400).json({ message: "Source and destination required" });
    }

    // Fetch all stations
    const stations = await Station.find({}).lean();
    if (!stations.length) return res.status(404).json({ message: "No stations found" });

    // STEP 1: Build stationMap {code: {name, lines, neighbours}}
    const stationMap = {};
    const nameToCode = {}; // map names → codes for neighbour resolution

    stations.forEach(s => {
      if (!s.code || !s.name) return;

      const code = s.code.trim().toUpperCase();
      const name = s.name.trim();

      // Initialize station
      stationMap[code] = stationMap[code] || {
        code,
        name,
        lines: new Set(),
        neighbours: new Set()
      };
      stationMap[code].lines.add(s.line);

      // Map name → code (for neighbour resolution)
      nameToCode[name.toUpperCase()] = code;
    });

    // STEP 2: Populate neighbours
    stations.forEach(s => {
      if (!s.code || !s.neighbours) return;
      const code = s.code.trim().toUpperCase();

      s.neighbours.forEach(n => {
        if (!n) return;
        const nCode = nameToCode[n.trim().toUpperCase()] || n.trim().toUpperCase();
        if (stationMap[nCode]) {
          stationMap[code].neighbours.add(nCode);
        }
      });
    });

    // Convert sets → arrays
    Object.values(stationMap).forEach(st => {
      st.neighbours = Array.from(st.neighbours);
      st.lines = Array.from(st.lines);
    });

    // Validate source & destination
    if (!stationMap[source]) return res.status(400).json({ message: "Invalid source code" });
    if (!stationMap[destination]) return res.status(400).json({ message: "Invalid destination code" });

    // STEP 3: BFS to find path
    const queue = [[source]];
    const visited = new Set([source]);
    let path = null;

    while (queue.length) {
      const currentPath = queue.shift();
      const last = currentPath[currentPath.length - 1];

      if (last === destination) {
        path = currentPath;
        break;
      }

      stationMap[last].neighbours.forEach(neighbour => {
        if (!visited.has(neighbour)) {
          visited.add(neighbour);
          queue.push([...currentPath, neighbour]);
        }
      });
    }

    if (!path) return res.status(404).json({ message: "No route found" });

    // STEP 4: Fare calculation
    const distance = path.length - 1;
    const fare = distance * 10 * persons;

    // STEP 5: Build readable route with names and lines
    const readableRoute = path.map(code => ({
      code,
      name: stationMap[code].name,
      lines: stationMap[code].lines
    }));

    return res.json({
      source,
      destination,
      persons,
      distance,
      finalFare: fare,
      route: readableRoute
    });

  } catch (err) {
    console.error("FARE ERROR:", err);
    return res.status(500).json({ message: "Error calculating fare" });
  }
});

*/


const axios = require("axios");

app.get("/stations/fare", async (req, res) => {
  try {
    const source = (req.query.source || "").trim().toUpperCase();
    const destination = (req.query.destination || "").trim().toUpperCase();
    const persons = parseInt(req.query.persons) || 1;

    if (!source || !destination) {
      return res.status(400).json({ message: "Source and destination required" });
    }

    // Call your /stations endpoint to get the route
    const response = await axios.get(`http://localhost:3000/stations`, {
      params: { source, destination },
    });

    const route = response.data.stations; // array of {code, name, lines}
    const distance = route.length - 1;

    // STEP 1: Base fare
    const baseFare = distance * 10 * persons;

    // STEP 2: Calculate surcharges (example)
    const surchargeAmounts = {
      weapons: 50,
      food: 30,
      ticketMissing: 100,
      drinks: 20,
      smoking: 40,
    };
    let totalSurcharge = 0;
    if (req.query.weapons === "true") totalSurcharge += surchargeAmounts.weapons;
    if (req.query.food === "true") totalSurcharge += surchargeAmounts.food;
    if (req.query.ticketMissing === "true") totalSurcharge += surchargeAmounts.ticketMissing;
    if (req.query.drinks === "true") totalSurcharge += surchargeAmounts.drinks;
    if (req.query.smoking === "true") totalSurcharge += surchargeAmounts.smoking;

    const fareWithSurcharge = baseFare + totalSurcharge;

    // STEP 3: Discounts
    let discountPercentage = 0;
    if (req.query.metroCard === "true") discountPercentage += 10;
    if (req.query.student === "true") discountPercentage += 15;
    else if (req.query.senior === "true") discountPercentage += 20;
    if (req.query.appTicket === "true") discountPercentage += 5;
    if (req.query.qrScan === "true") discountPercentage += 5;

    if (discountPercentage > 30) discountPercentage = 30; // max cap

    const discountAmount = (fareWithSurcharge * discountPercentage) / 100;
    const finalFare = fareWithSurcharge - discountAmount;

    // STEP 4: Return response
    res.json({
      source,
      destination,
      persons,
      distance,
      baseFare,
      totalSurcharge,
      discountPercentage,
      discountAmount,
      finalFare,
      route,
    });

  } catch (err) {
    console.error("FARE ERROR:", err.message);
    if (err.response && err.response.status === 404) {
      return res.status(404).json({ message: "No route found" });
    }
    res.status(500).json({ message: "Error calculating fare" });
  }
});




// booking  endpoint for creating and storing the booking details in the mongodb
app.post("/booking", async (req, res) => {
  try {
    const { source, destination, persons = 1 } = req.body;

    const fareRes = await Station.find({});
    if (!fareRes.length) {
      return res.status(400).json({ message: "Stations not found" });
    }

    const booking = await Booking.create({
      bookingId: uuidv4(),
      source,
      destination,
      persons,
      fare: persons * 10,
    });

    res.status(201).json({
      success: true,
      bookingId: booking.bookingId,
      status: booking.status,
    });
  } catch {
    res.status(500).json({ message: "Failed to create booking" });
  }
});

// Confirm booking after successfull payment
app.put("/booking/confirm/:bookingId", async (req, res) => {
  try {
    const booking = await Booking.findOneAndUpdate(
      { bookingId: req.params.bookingId },
      { status: "CONFIRMED", paymentId: req.body.paymentId },
      { new: true },
    );

    if (!booking) {
      return res.status(404).json({ message: "Booking not found" });
    }

    res.json({ success: true, booking });
  } catch {
    res.status(500).json({ message: "Failed to confirm booking" });
  }
});

/*
// Generate QR
app.get("/booking/qr/:bookingId", async (req, res) => {
  try {
    const booking = await Booking.findOne({ bookingId: req.params.bookingId });

    if (!booking || booking.status !== "CONFIRMED") {
      return res.status(400).json({ message: "QR not available" });
    }

    const qrPayload = {
      bookingId: booking.bookingId,
      source: booking.source,
      destination: booking.destination,
      persons: booking.persons,
      fare: booking.fare,
      time: booking.createdAt.toLocaleTimeString("en-IN", {
        timeZone: "Asia/Kolkata",
        hour12: false
      })
    };

    const qrBuffer = await QRCode.toBuffer(JSON.stringify(qrPayload), {
      type: "png"
    });

    if (req.accepts("image/png")) {
      return res.type("image/png").send(qrBuffer);
    }

    if (req.accepts("text/plain")) {
      return res.type("text/plain").send(qrBuffer.toString("base64"));
    }

    return res.status(406).json({
      message: "Supported formats: image/png, text/plain"
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "QR generation failed" });
  }
}); */

// generating the qr code using the accept header - text/plain or image/png
// content negotiation

app.get("/booking/qr/:bookingId", async (req, res) => {
  try {
    const { bookingId } = req.params;

    // Fetch booking
    const booking = await Booking.findOne({ bookingId });

    if (!booking) {
      return res.status(404).json({
        success: false,
        message: "Booking not found",
      });
    }

    if (booking.status !== "CONFIRMED") {
      return res.status(400).json({
        success: false,
        message: "QR code allowed only for confirmed bookings",
      });
    }

    //  QR payload
    const qrPayload = JSON.stringify({
      bookingId: booking.bookingId,
      source: booking.source,
      destination: booking.destination,
      persons: booking.persons,
      fare: booking.fare,
      time: booking.createdAt.toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        hour12: false,
      }),
    });

    // Generate QR PNG buffer ONCE
    const qrBuffer = await QRCode.toBuffer(qrPayload, {
      type: "png",
      errorCorrectionLevel: "H",
    });

    // Decide response format
    const accept = req.headers.accept || "";
    const format = req.query.format;

    // ---- Explicit query param wins ----
    if (format === "text") {
      res.type("text/plain");
      return res.send(qrBuffer.toString("base64"));
    }

    if (format === "json") {
      return res.json({
        success: true,
        bookingId: booking.bookingId,
        qrBase64: qrBuffer.toString("base64"),
      });
    }

    if (format === "image") {
      res.type("image/png");
      return res.send(qrBuffer);
    }

    // ---- HTTP Content Negotiation ----
    if (accept.includes("text/plain")) {
      res.type("text/plain");
      return res.send(qrBuffer.toString("base64"));
    }

    if (accept.includes("application/json")) {
      return res.json({
        success: true,
        bookingId: booking.bookingId,
        qrBase64: qrBuffer.toString("base64"),
      });
    }

    // ---- Default (browser-safe) ----
    res.type("image/png");
    return res.send(qrBuffer);
  } catch (err) {
    console.error("QR generation error:", err);
    return res.status(500).json({
      success: false,
      message: "Failed to generate QR code",
    });
  }
});

// starting the server

connectDB().then(() => {
  app.listen(port, () => {
    console.log(`Server running at http://localhost:${port}`);
  });
});
