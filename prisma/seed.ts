import bcrypt from "bcryptjs";
import { prisma } from "../src/config/prisma";

async function main() {
  console.log("Seeding RentZ MySQL database...");

  const defaultPasswordHash = await bcrypt.hash("password123", 10);

  // 1. Pickup Hubs
  const hubs = [
    {
      id: "hub-indiranagar",
      name: "RentZ Central Hub - Indiranagar",
      address: "100ft Road, Near CMH Metro Station, Indiranagar, Bengaluru - 560038",
      timings: "9:00 AM - 9:00 PM (Mon - Sun)",
      phone: "+91 80 4123 4567",
      city: "Bengaluru",
      isActive: true,
    },
    {
      id: "hub-koramangala",
      name: "RentZ West Hub - Koramangala",
      address: "80ft Road, 5th Block, Opp. Sony World Signal, Koramangala, Bengaluru - 560095",
      timings: "8:30 AM - 9:30 PM (Mon - Sun)",
      phone: "+91 80 4234 5678",
      city: "Bengaluru",
      isActive: true,
    },
    {
      id: "hub-hsr",
      name: "RentZ South Hub - HSR Layout",
      address: "27th Main Rd, Sector 3, Near HSR Club, HSR Layout, Bengaluru - 560102",
      timings: "9:00 AM - 9:00 PM (Mon - Sun)",
      phone: "+91 80 4345 6789",
      city: "Bengaluru",
      isActive: true,
    },
    {
      id: "hub-whitefield",
      name: "RentZ East Hub - Whitefield",
      address: "ITPL Main Road, Prestige Shantiniketan Gate 2, Whitefield, Bengaluru - 560066",
      timings: "9:00 AM - 8:30 PM (Mon - Sun)",
      phone: "+91 80 4456 7890",
      city: "Bengaluru",
      isActive: true,
    },
  ];

  for (const hub of hubs) {
    await prisma.pickupHub.upsert({
      where: { id: hub.id },
      update: hub,
      create: hub,
    });
  }

  // 2. Platform Configs
  const configs = [
    {
      key: "fee_config",
      value: {
        providerCommissionPercent: 10.0,
        renterConvenienceFee: 49.0,
        gstPercent: 18.0,
        lateInterestDailyPercent: 1.5,
      },
    },
    {
      key: "razorpay_config",
      value: {
        keyId: "rzp_test_99zRentZEscrowLive",
        keySecret: "rzp_secret_RentZMarketplace2026",
        webhookSecret: "whsec_RentZ_EscrowWebhook_99182",
        isLiveMode: false,
        currency: "INR",
        autoRefundDeposit: true,
      },
    },
    {
      key: "contact_config",
      value: {
        officeTitle: "RentZ Marketplace HQ — Indiranagar",
        officeAddress: "100ft Road, Near CMH Metro Station, Indiranagar, Bengaluru - 560038",
        phones: "+91 80 4000 8000 / +91 98450 00000",
        workingHours: "9:00 AM - 9:00 PM (Mon - Sun)",
        supportEmail: "support@rentz.in",
        mapQuery: "100ft Road Indiranagar Bengaluru",
      },
    },
    {
      key: "smtp_config",
      value: {
        provider: "zoho",
        host: "smtp.zoho.in",
        port: 465,
        secure: true,
        user: "",
        pass: "",
        fromName: "RentZ Marketplace",
        fromEmail: "noreply@rentz.in",
        isActive: false,
      },
    },
  ];

  for (const cfg of configs) {
    await prisma.platformConfig.upsert({
      where: { key: cfg.key },
      update: { value: cfg.value },
      create: cfg,
    });
  }

  // 3. Identity Doc Types
  const identityDocs = [
    { id: "doc-aadhaar", name: "Aadhaar Card", isMandatoryDefault: true, isActive: true, description: "12-digit UIDAI card (mandatory proof)" },
    { id: "doc-dl", name: "Driving License", isMandatoryDefault: false, isActive: true, description: "State RTO photo driving license" },
    { id: "doc-passport", name: "Passport", isMandatoryDefault: false, isActive: true, description: "Republic of India International Passport" },
    { id: "doc-voter", name: "Voter ID Card", isMandatoryDefault: false, isActive: true, description: "Election Commission of India EPIC card" },
    { id: "doc-employee", name: "Employee ID", isMandatoryDefault: false, isActive: true, description: "Corporate organization employee work badge" },
    { id: "doc-student", name: "College Student ID", isMandatoryDefault: false, isActive: true, description: "Recognized university or college student ID" },
  ];

  for (const doc of identityDocs) {
    await prisma.identityDocType.upsert({
      where: { id: doc.id },
      update: doc,
      create: doc,
    });
  }

  // 4. Website Pages
  const websitePages = [
    { slug: "about", title: "About RentZ Platform & 4 Pillars", lastUpdated: "2026-11-29", isPublished: true },
    { slug: "terms", title: "Terms and Conditions of Rental", lastUpdated: "2026-11-29", isPublished: true },
    { slug: "privacy", title: "Privacy Policy & ID Encryption", lastUpdated: "2026-11-29", isPublished: true },
  ];

  for (const page of websitePages) {
    await prisma.websitePage.upsert({
      where: { slug: page.slug },
      update: page,
      create: page,
    });
  }

  // 5. Product Categories
  const categories = [
    { id: "cat-appliances", name: "Appliances", parentId: null, slug: "appliances", isActive: true },
    { id: "cat-washing-machines", name: "Washing Machines", parentId: "cat-appliances", slug: "washing-machines", isActive: true },
    { id: "cat-smartphones", name: "Smartphones", parentId: null, slug: "smartphones", isActive: true },
    { id: "cat-bicycles", name: "Bicycles & Mobility", parentId: null, slug: "bicycles-mobility", isActive: true },
    { id: "cat-cooling", name: "Cooling & AC", parentId: null, slug: "cooling-ac", isActive: true },
    { id: "cat-eyewear", name: "Eyewear & VR", parentId: null, slug: "eyewear-vr", isActive: true },
    { id: "cat-vr-headsets", name: "VR Headsets", parentId: "cat-eyewear", slug: "vr-headsets", isActive: true },
    { id: "cat-cameras", name: "Cameras & Creatives", parentId: null, slug: "cameras-creatives", isActive: true },
    { id: "cat-tools", name: "Tools & DIY", parentId: null, slug: "tools-diy", isActive: true },
  ];

  for (const cat of categories) {
    await prisma.productCategory.upsert({
      where: { id: cat.id },
      update: cat,
      create: cat,
    });
  }

  // 6. Users
  const users = [
    {
      id: "user-renter-1",
      email: "arjun.sharma@example.com",
      passwordHash: defaultPasswordHash,
      firstName: "Arjun",
      lastName: "Sharma",
      phone: "+91 98765 43210",
      address: "Flat 402, Green Glen Layout, Bellandur, Bengaluru - 560103",
      status: "Employed",
      gender: "Male",
      role: "renter" as const,
      isEmailVerified: true,
      isActive: true,
      ownerKycStatus: "NOT_APPLIED" as const,
      kycDocuments: [],
      rating: 4.8,
    },
    {
      id: "user-owner-verified",
      email: "priya.nair@example.com",
      passwordHash: defaultPasswordHash,
      firstName: "Priya",
      lastName: "Nair",
      phone: "+91 98450 11223",
      address: "Villa 18, Palm Meadows, Whitefield, Bengaluru - 560066",
      status: "Self-Employed",
      gender: "Female",
      role: "owner" as const,
      isEmailVerified: true,
      isActive: true,
      ownerKycStatus: "APPROVED" as const,
      kycDocuments: [
        {
          idType: "Aadhaar Card",
          idNumber: "5423 8812 9012",
          documentUrl: "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800&auto=format&fit=crop&q=60",
          submittedAt: "2026-09-01T12:00:00Z",
        },
        {
          idType: "Electricity Bill",
          idNumber: "EB-901827",
          documentUrl: "https://images.unsplash.com/photo-1586281380349-632531db7ed4?w=800&auto=format&fit=crop&q=60",
          submittedAt: "2026-09-01T12:05:00Z",
        },
      ],
      rating: 4.9,
    },
    {
      id: "user-owner-pending",
      email: "rohit.verma@example.com",
      passwordHash: defaultPasswordHash,
      firstName: "Rohit",
      lastName: "Verma",
      phone: "+91 99160 33445",
      address: "32, 1st Cross, Jayanagar 4th Block, Bengaluru - 560011",
      status: "Student",
      gender: "Male",
      role: "owner" as const,
      isEmailVerified: true,
      isActive: true,
      ownerKycStatus: "PENDING" as const,
      kycDocuments: [
        {
          idType: "Driving License",
          idNumber: "KA-01-2022-0098711",
          documentUrl: "https://images.unsplash.com/photo-1544717305-2782549b5136?w=800&auto=format&fit=crop&q=60",
          submittedAt: "2026-11-28T14:30:00Z",
        },
        {
          idType: "College ID",
          idNumber: "RVCE-2024-CS-092",
          documentUrl: "https://images.unsplash.com/photo-1523240795612-9a054b0db644?w=800&auto=format&fit=crop&q=60",
          submittedAt: "2026-11-28T14:32:00Z",
        },
      ],
      rating: 4.7,
    },
    {
      id: "user-admin",
      email: "admin@rentz.in",
      passwordHash: defaultPasswordHash,
      firstName: "RentZ",
      lastName: "Administrator",
      phone: "+91 80 4000 8000",
      address: "RentZ HQ, Tech Park, Indiranagar, Bengaluru - 560038",
      status: "Employed",
      gender: "Other",
      role: "admin" as const,
      isEmailVerified: true,
      isActive: true,
      ownerKycStatus: "APPROVED" as const,
      kycDocuments: [],
      rating: 5.0,
    },
  ];

  for (const u of users) {
    await prisma.user.upsert({
      where: { id: u.id },
      update: u,
      create: u,
    });
  }

  // 7. Items (active + pending_approval)
  const itemsData = [
    {
      id: "item-wash-machine",
      slug: "whirlpool-7-5kg-top-load-washing-machine",
      keywords: ["washing machine", "laundry", "whirlpool"],
      title: "Whirlpool 7.5kg 5-Star Fully Automatic Top Load Washing Machine",
      category: "Appliances",
      description:
        "Powerful 6th Sense Smart Technology washing machine with 12 wash programs, Hard Water Wash, Zero Pressure Fill, and Spiro Wash 360 drum movement. Thoroughly sanitized before delivery.",
      images: [
        "https://images.unsplash.com/photo-1626806787461-102c1bfaaea1?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1610557892470-55d9e80c0bce?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1582735689369-4fe89db7114c?w=800&auto=format&fit=crop&q=80",
      ],
      rates: { daily: 120, weekly: 650, monthly: 1850 },
      safetyDeposit: 2500,
      lateFeeDailyPercent: 1.5,
      lateFeePerDay: 180,
      stock: 4,
      rating: 4.8,
      reviewCount: 38,
      condition: "Like New",
      fulfillment: "both",
      hasHomeDelivery: true,
      isOfficialFleet: false,
      status: "active" as const,
      deliveryFeeRange: { min: 149, max: 299, defaultEstimate: 199 },
      hubIds: ["hub-indiranagar", "hub-koramangala"],
      idRequirements: {
        requiredCount: 1,
        allowedTypes: ["Aadhaar Card", "Driving License", "Passport", "Voter ID"],
        mandatoryTypes: ["Aadhaar Card"],
      },
      specifications: [
        { id: "spec-1", name: "Brand", value: "Whirlpool" },
        { id: "spec-2", name: "Capacity", value: "7.5 kg (Ideal for 3-4 members)" },
        { id: "spec-3", name: "Energy Rating", value: "5 Star BEE Certified" },
        { id: "spec-4", name: "Motor Speed", value: "740 RPM Turbo Spin" },
        { id: "spec-5", name: "Dimensions", value: "54 x 56 x 88 cm" },
        { id: "spec-6", name: "Inlet Hose Included", value: "Yes (with quick tap adapter)" },
      ],
      ownerId: "user-owner-verified",
      ownerLocation: "Whitefield, Bengaluru",
      featured: true,
    },
    {
      id: "item-iphone-15",
      slug: "apple-iphone-15-pro-128gb-titanium",
      keywords: ["iphone", "smartphone", "apple"],
      title: "Apple iPhone 15 Pro (128GB, Natural Titanium) - Clean Unlocked",
      category: "Smartphones",
      description:
        "A17 Pro chip, aerospace-grade titanium design, 48MP main camera system with 3x optical zoom, Action Button, and USB-C connectivity. Includes Apple silicon case and original braided cable.",
      images: [
        "https://images.unsplash.com/photo-1592750475338-74b7b21085ab?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1591337676887-a217a6970a8a?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1510557880182-3d4d3cba35a5?w=800&auto=format&fit=crop&q=80",
      ],
      rates: { daily: 499, weekly: 2500, monthly: 7500 },
      safetyDeposit: 12000,
      lateFeeDailyPercent: 2.0,
      lateFeePerDay: 600,
      stock: 2,
      rating: 4.9,
      reviewCount: 52,
      condition: "Brand New",
      fulfillment: "both",
      hasHomeDelivery: true,
      isOfficialFleet: true,
      status: "active" as const,
      deliveryFeeRange: { min: 79, max: 149, defaultEstimate: 99 },
      hubIds: ["hub-indiranagar", "hub-koramangala", "hub-hsr"],
      idRequirements: {
        requiredCount: 2,
        allowedTypes: ["Aadhaar Card", "Passport", "Driving License", "Employee ID"],
        mandatoryTypes: ["Aadhaar Card"],
      },
      specifications: [
        { id: "spec-1", name: "Chipset", value: "Apple A17 Pro (3nm architecture)" },
        { id: "spec-2", name: "Display", value: "6.1-inch Super Retina XDR OLED (120Hz ProMotion)" },
        { id: "spec-3", name: "Storage", value: "128 GB NVMe" },
        { id: "spec-4", name: "Camera", value: "48MP Main + 12MP Ultra Wide + 12MP 3x Telephoto" },
        { id: "spec-5", name: "Battery Health", value: "100% Original Capacity" },
        { id: "spec-6", name: "SIM", value: "1 Physical Nano-SIM + eSIM enabled" },
      ],
      ownerId: "user-admin",
      ownerLocation: "Indiranagar, Bengaluru",
      featured: true,
    },
    {
      id: "item-trek-bike",
      slug: "trek-marlin-6-gen-3-mountain-bicycle",
      keywords: ["bicycle", "mtb", "cycle"],
      title: "Trek Marlin 6 Gen 3 Mountain Bicycle (29-inch Wheels, Hydraulic Brakes)",
      category: "Bicycles & Mobility",
      description:
        "Trail-ready cross country MTB with lightweight Alpha Silver aluminum frame, SR Suntour suspension fork with lockout, Shimano Deore 1x10 drivetrain, and Tektro hydraulic disc brakes. Helmet & lock provided.",
      images: [
        "https://images.unsplash.com/photo-1485965120184-e220f721d03e?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1532298229144-0ec0c57515c7?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1507035895480-2b3156c31fc8?w=800&auto=format&fit=crop&q=80",
      ],
      rates: { daily: 250, weekly: 1200, monthly: 3500 },
      safetyDeposit: 3000,
      lateFeeDailyPercent: 1.5,
      lateFeePerDay: 300,
      stock: 5,
      rating: 4.7,
      reviewCount: 29,
      condition: "Like New",
      fulfillment: "both",
      hasHomeDelivery: true,
      isOfficialFleet: false,
      status: "active" as const,
      deliveryFeeRange: { min: 120, max: 240, defaultEstimate: 160 },
      hubIds: ["hub-indiranagar", "hub-hsr"],
      idRequirements: {
        requiredCount: 1,
        allowedTypes: ["Aadhaar Card", "Driving License", "Student ID"],
        mandatoryTypes: [],
      },
      specifications: [
        { id: "spec-1", name: "Frame Size", value: "Medium (Suitable for 5'5\" - 5'10\")" },
        { id: "spec-2", name: "Gears", value: "Shimano Deore 10-Speed 1x10 setup" },
        { id: "spec-3", name: "Brakes", value: "Tektro HD-M275 Hydraulic Disc" },
        { id: "spec-4", name: "Fork Travel", value: "100mm Suspension with Hydraulic Lockout" },
        { id: "spec-5", name: "Wheel Size", value: "Bontrager Kovee 29-inch Tubeless Ready" },
        { id: "spec-6", name: "Accessories Included", value: "Safety Helmet, High-Grade Chain Lock, Bell" },
      ],
      ownerId: "user-owner-verified",
      ownerLocation: "Whitefield, Bengaluru",
      featured: true,
    },
    {
      id: "item-vr-specs",
      slug: "meta-quest-3-512gb-mixed-reality-vr",
      keywords: ["vr headset", "meta quest", "gaming"],
      title: "Meta Quest 3 (512GB) Mixed Reality Smart Glasses / VR Headset Kit",
      category: "Eyewear & VR",
      description:
        "Breakthrough mixed reality headset with high-resolution Color Passthrough, pancake optics 4K+ Infinite Display, Snapdragon XR2 Gen 2, and TruTouch haptics. Comes with carrying case, head strap, and 2 controllers.",
      images: [
        "https://images.unsplash.com/photo-1593508512255-86ab42a8e620?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1592478411213-6153e4ebc07d?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1535223289827-42f1e9919769?w=800&auto=format&fit=crop&q=80",
      ],
      rates: { daily: 399, weekly: 1900, monthly: 5500 },
      safetyDeposit: 6000,
      lateFeeDailyPercent: 1.5,
      lateFeePerDay: 450,
      stock: 3,
      rating: 4.9,
      reviewCount: 44,
      condition: "Brand New",
      fulfillment: "both",
      hasHomeDelivery: true,
      isOfficialFleet: true,
      status: "active" as const,
      deliveryFeeRange: { min: 79, max: 149, defaultEstimate: 99 },
      hubIds: ["hub-indiranagar", "hub-koramangala", "hub-hsr"],
      idRequirements: {
        requiredCount: 2,
        allowedTypes: ["Aadhaar Card", "Driving License", "Passport", "Employee ID"],
        mandatoryTypes: ["Aadhaar Card"],
      },
      specifications: [
        { id: "spec-1", name: "Resolution", value: "2064x2208 pixels per eye (4K+ Infinite Display)" },
        { id: "spec-2", name: "Refresh Rate", value: "Up to 120Hz smooth refresh rate" },
        { id: "spec-3", name: "Storage", value: "512 GB high speed flash" },
        { id: "spec-4", name: "Passthrough", value: "Dual RGB color cameras (18 PPD)" },
        { id: "spec-5", name: "Audio", value: "Integrated 3D spatial audio speakers" },
        { id: "spec-6", name: "Weight", value: "515 grams with standard facial interface" },
      ],
      ownerId: "user-admin",
      ownerLocation: "Indiranagar, Bengaluru",
      featured: true,
    },
    {
      id: "item-portable-ac",
      slug: "blue-star-1-0-ton-portable-ac",
      keywords: ["portable ac", "air conditioner", "cooling"],
      title: "Blue Star 1.0 Ton Portable Air Conditioner (Anti-Bacterial, Self-Evaporative)",
      category: "Cooling & AC",
      description:
        "Move cool air wherever you need it. High efficiency rotary compressor with Hydrophilic Golden Evaporator fins, remote control, castor wheels, and easy-install window exhaust kit. No permanent installation required.",
      images: [
        "https://images.unsplash.com/photo-1585338107529-13afc5f02586?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1621905251189-08b45d6a269e?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1545259741-2ea3ebf61fa3?w=800&auto=format&fit=crop&q=80",
      ],
      rates: { daily: 299, weekly: 1500, monthly: 4200 },
      safetyDeposit: 4000,
      lateFeeDailyPercent: 1.5,
      lateFeePerDay: 350,
      stock: 3,
      rating: 4.6,
      reviewCount: 22,
      condition: "Good",
      fulfillment: "both",
      hasHomeDelivery: true,
      isOfficialFleet: false,
      status: "active" as const,
      deliveryFeeRange: { min: 199, max: 399, defaultEstimate: 249 },
      hubIds: ["hub-indiranagar", "hub-koramangala"],
      idRequirements: {
        requiredCount: 1,
        allowedTypes: ["Aadhaar Card", "Driving License", "Electricity Bill"],
        mandatoryTypes: ["Aadhaar Card"],
      },
      specifications: [
        { id: "spec-1", name: "Cooling Capacity", value: "1 Ton (3500 Watts)" },
        { id: "spec-2", name: "Ideal Room Size", value: "Up to 110 sq ft" },
        { id: "spec-3", name: "Refrigerant", value: "R410A Eco-Friendly" },
        { id: "spec-4", name: "Portability", value: "4 Heavy Duty 360-degree Castor Wheels" },
        { id: "spec-5", name: "Filter Type", value: "Silver Ion Anti-Bacterial + Dust Filter" },
        { id: "spec-6", name: "Accessories", value: "Flexible Exhaust Hose, Window Slider Kit, Remote" },
      ],
      ownerId: "user-owner-verified",
      ownerLocation: "Whitefield, Bengaluru",
      featured: false,
    },
    {
      id: "item-pedestal-fan",
      slug: "havells-high-speed-400mm-pedestal-fan",
      keywords: ["pedestal fan", "fan", "cooling"],
      title: "Havells High-Speed 400mm Pedestal Tower Fan (Low Noise, Auto Oscillation)",
      category: "Cooling & AC",
      description:
        "Powerful 2100 RPM copper motor pedestal fan with aerodynamic 3-leaf blade design, telescopic height adjustment, smooth 80-degree oscillation, and thermal overload protection. Ideal for bedrooms or home offices.",
      images: [
        "https://images.unsplash.com/photo-1565183997392-2f6f122e5912?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1585771724684-38269d6639fd?w=800&auto=format&fit=crop&q=80",
      ],
      rates: { daily: 70, weekly: 350, monthly: 950 },
      safetyDeposit: 1000,
      lateFeeDailyPercent: 1.5,
      lateFeePerDay: 100,
      stock: 7,
      rating: 4.5,
      reviewCount: 19,
      condition: "Like New",
      fulfillment: "both",
      hasHomeDelivery: true,
      isOfficialFleet: false,
      status: "active" as const,
      deliveryFeeRange: { min: 69, max: 129, defaultEstimate: 89 },
      hubIds: ["hub-indiranagar", "hub-koramangala", "hub-hsr"],
      idRequirements: {
        requiredCount: 1,
        allowedTypes: ["Aadhaar Card", "Driving License", "Student ID", "Voter ID"],
        mandatoryTypes: [],
      },
      specifications: [
        { id: "spec-1", name: "Sweep / Blade Size", value: "400 mm" },
        { id: "spec-2", name: "Air Delivery", value: "95 m³/min High Thrust" },
        { id: "spec-3", name: "Speed Settings", value: "3 Speed Soft Touch Control" },
        { id: "spec-4", name: "Motor", value: "100% Copper Winding Motor (2100 RPM)" },
        { id: "spec-5", name: "Height Adjustable", value: "Yes, from 110cm to 140cm" },
      ],
      ownerId: "user-owner-verified",
      ownerLocation: "Whitefield, Bengaluru",
      featured: false,
    },
    {
      id: "item-sony-camera",
      slug: "sony-alpha-a7-iv-mirrorless-camera",
      keywords: ["sony camera", "mirrorless", "photography"],
      title: "Sony Alpha A7 IV Mirrorless Kit with FE 24-70mm f/2.8 GM Lens & 2 Batteries",
      category: "Cameras & Creatives",
      description:
        "33MP Full-Frame Exmor R CMOS hybrid camera. 4K 60p 10-bit recording, 759-point AF with real-time Eye AF for Humans/Animals/Birds, S-Cinetone color profile. Includes 128GB V90 SD card, dual battery charger, and bag.",
      images: [
        "https://images.unsplash.com/photo-1516035069371-29a1b244cc32?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1502920917128-1aa500764cbd?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=800&auto=format&fit=crop&q=80",
      ],
      rates: { daily: 850, weekly: 4200, monthly: 12500 },
      safetyDeposit: 15000,
      lateFeeDailyPercent: 2.0,
      lateFeePerDay: 1000,
      stock: 2,
      rating: 4.95,
      reviewCount: 61,
      condition: "Like New",
      fulfillment: "both",
      hasHomeDelivery: true,
      isOfficialFleet: true,
      status: "active" as const,
      deliveryFeeRange: { min: 99, max: 199, defaultEstimate: 120 },
      hubIds: ["hub-indiranagar", "hub-koramangala"],
      idRequirements: {
        requiredCount: 2,
        allowedTypes: ["Aadhaar Card", "Passport", "Driving License"],
        mandatoryTypes: ["Aadhaar Card"],
      },
      specifications: [
        { id: "spec-1", name: "Sensor", value: "33MP Full-Frame Back-Illuminated Exmor R CMOS" },
        { id: "spec-2", name: "Video Capabilities", value: "4K 60p 10-bit 4:2:2 All-Intra" },
        { id: "spec-3", name: "Lens Included", value: "Sony FE 24-70mm F2.8 G Master" },
        { id: "spec-4", name: "Stabilization", value: "5-axis In-body Image Stabilization (5.5 stops)" },
        { id: "spec-5", name: "Card Slots", value: "Dual Slots (CFexpress Type A & SD UHS-II)" },
        { id: "spec-6", name: "Kit Accessories", value: "2x NP-FZ100 Batteries, Dual Charger, Bag, 128GB Card" },
      ],
      ownerId: "user-admin",
      ownerLocation: "Indiranagar, Bengaluru",
      featured: true,
    },
    {
      id: "item-bosch-drill",
      slug: "bosch-gsb-18v-cordless-impact-drill",
      keywords: ["cordless drill", "power tool", "bosch"],
      title: "Bosch Professional GSB 18V-50 Cordless Impact Drill & 35-Piece Bit Set",
      category: "Tools & DIY",
      description:
        "Brushless heavy-duty 18V impact drill driver with 50 Nm torque. Suitable for masonry, wood, and metal drilling. Includes two 2.0Ah lithium-ion batteries, quick charger, and heavy-duty L-BOXX carrying case.",
      images: [
        "https://images.unsplash.com/photo-1504148455328-c376907d081c?w=800&auto=format&fit=crop&q=80",
        "https://images.unsplash.com/photo-1572981779307-38b8cabb2407?w=800&auto=format&fit=crop&q=80",
      ],
      rates: { daily: 150, weekly: 750, monthly: 2100 },
      safetyDeposit: 2000,
      lateFeeDailyPercent: 1.5,
      lateFeePerDay: 200,
      stock: 4,
      rating: 4.8,
      reviewCount: 31,
      condition: "Good",
      fulfillment: "both",
      hasHomeDelivery: true,
      isOfficialFleet: false,
      status: "active" as const,
      deliveryFeeRange: { min: 79, max: 149, defaultEstimate: 99 },
      hubIds: ["hub-indiranagar", "hub-hsr"],
      idRequirements: {
        requiredCount: 1,
        allowedTypes: ["Aadhaar Card", "Driving License", "Voter ID"],
        mandatoryTypes: [],
      },
      specifications: [
        { id: "spec-1", name: "Max Torque", value: "50 Nm Hard / 28 Nm Soft" },
        { id: "spec-2", name: "Battery System", value: "18V Professional Dual Li-Ion 2.0Ah" },
        { id: "spec-3", name: "Chuck Capacity", value: "1.5 mm to 13 mm All-Metal Chuck" },
        { id: "spec-4", name: "Impact Rate", value: "27,000 BPM Masonry Hammering" },
        { id: "spec-5", name: "Bits Included", value: "35-Piece Wood, Steel & Masonry Bits + Screw Drivers" },
      ],
      ownerId: "user-owner-verified",
      ownerLocation: "Whitefield, Bengaluru",
      featured: false,
    },
    {
      id: "item-pending-dji-drone",
      slug: "dji-mini-4-pro-fly-more-combo",
      keywords: ["drone", "dji", "camera"],
      title: "DJI Mini 4 Pro Fly More Combo (RC 2 Screen Remote, 4K/60fps HDR)",
      category: "Cameras & Creatives",
      description:
        "Sub-249g ultra-light foldable drone, omnidirectional obstacle sensing, 34-min flight time per battery (3 batteries included), ND filter set.",
      images: ["https://images.unsplash.com/photo-1508614589041-895b88991e3e?w=800&auto=format&fit=crop&q=80"],
      rates: { daily: 650, weekly: 3200, monthly: 9500 },
      safetyDeposit: 15000,
      lateFeeDailyPercent: 2.0,
      lateFeePerDay: 800,
      stock: 1,
      rating: 0,
      reviewCount: 0,
      condition: "Brand New",
      fulfillment: "both",
      hasHomeDelivery: true,
      isOfficialFleet: false,
      status: "pending_approval" as const,
      deliveryFeeRange: { min: 149, max: 299, defaultEstimate: 199 },
      hubIds: ["hub-indiranagar"],
      idRequirements: { requiredCount: 2, allowedTypes: ["Aadhaar Card", "Passport"], mandatoryTypes: ["Aadhaar Card"] },
      specifications: [
        { id: "s-1", name: "Sensor", value: "1/1.3-inch CMOS" },
        { id: "s-2", name: "Max Flight Time", value: "34 mins per battery" },
      ],
      ownerId: "user-owner-verified",
      ownerLocation: "Whitefield, Bengaluru",
      featured: false,
    },
    {
      id: "item-pending-ps5",
      slug: "sony-playstation-5-slim-digital-edition",
      keywords: ["ps5", "playstation", "gaming"],
      title: "Sony PlayStation 5 Slim Digital Edition (DualSense Controller + 1TB)",
      category: "Smartphones",
      description:
        "Ultra-high speed SSD, ray tracing, haptic feedback, 3D audio, and 2 wireless controllers with charging dock.",
      images: ["https://images.unsplash.com/photo-1606813907291-d86efa9b94db?w=800&auto=format&fit=crop&q=80"],
      rates: { daily: 399, weekly: 1999, monthly: 5499 },
      safetyDeposit: 8000,
      lateFeeDailyPercent: 1.5,
      lateFeePerDay: 500,
      stock: 2,
      rating: 0,
      reviewCount: 0,
      condition: "Like New",
      fulfillment: "pickup",
      hasHomeDelivery: false,
      isOfficialFleet: false,
      status: "pending_approval" as const,
      deliveryFeeRange: { min: 0, max: 0, defaultEstimate: 0 },
      hubIds: ["hub-koramangala"],
      idRequirements: { requiredCount: 1, allowedTypes: ["Aadhaar Card", "Driving License"], mandatoryTypes: ["Aadhaar Card"] },
      specifications: [
        { id: "s-1", name: "Storage", value: "1 TB Custom NVMe SSD" },
        { id: "s-2", name: "Resolution", value: "Up to 4K 120Hz HDR" },
      ],
      ownerId: "user-owner-verified",
      ownerLocation: "Whitefield, Bengaluru",
      featured: false,
    },
  ];

  for (const item of itemsData) {
    const { hubIds, ...itemFields } = item;
    await prisma.item.upsert({
      where: { id: item.id },
      update: itemFields,
      create: itemFields,
    });

    await prisma.itemPickupHub.deleteMany({ where: { itemId: item.id } });
    if (hubIds.length > 0) {
      await prisma.itemPickupHub.createMany({
        data: hubIds.map((hubId) => ({ itemId: item.id, hubId })),
        skipDuplicates: true,
      });
    }
  }

  // 8. Initial Rental Requests
  const seededItems = await prisma.item.findMany({
    include: { owner: true, pickupHubs: { include: { hub: true } } },
  });
  const itemMap = new Map(seededItems.map((i) => [i.id, i]));

  const buildSnapshot = (id: string) => {
    const it = itemMap.get(id)!;
    return {
      id: it.id,
      slug: it.slug,
      title: it.title,
      category: it.category,
      keywords: it.keywords,
      description: it.description,
      images: it.images,
      rates: it.rates,
      safetyDeposit: it.safetyDeposit,
      lateFeeDailyPercent: it.lateFeeDailyPercent,
      lateFeePerDay: it.lateFeePerDay,
      stock: it.stock,
      rating: it.rating,
      reviewCount: it.reviewCount,
      condition: it.condition,
      fulfillment: it.fulfillment,
      status: it.status,
      deliveryFeeRange: it.deliveryFeeRange,
      pickupHubs: it.pickupHubs.map((ph) => ph.hub),
      specifications: it.specifications,
      idRequirements: it.idRequirements,
      owner: {
        id: it.ownerId,
        name: it.owner.role === "admin" ? "RentZ Certified Fleet" : `${it.owner.firstName} ${it.owner.lastName}`,
        rating: it.owner.rating,
        isVerifiedOwner: it.owner.ownerKycStatus === "APPROVED",
        location: it.ownerLocation,
      },
      featured: it.featured,
    };
  };

  const requests = [
    {
      id: "RZ-2026-9041",
      itemId: "item-wash-machine",
      itemSnapshot: buildSnapshot("item-wash-machine"),
      renterId: "user-renter-1",
      submittedIdProofs: [
        {
          idType: "Aadhaar Card",
          idNumber: "9102 3341 8722",
          documentUrl: "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800&auto=format&fit=crop&q=60",
        },
      ],
      fulfillmentChosen: "delivery",
      deliveryAddress: "Flat 402, Green Glen Layout, Bellandur, Bengaluru - 560103",
      deliveryFeeRange: { min: 149, max: 299, defaultEstimate: 199 },
      finalizedDeliveryFee: 0,
      duration: {
        startDate: "2026-12-01",
        endDate: "2026-12-08",
        totalDays: 7,
        rateTier: "weekly",
      },
      financials: {
        baseRental: 650,
        safetyDeposit: 2500,
        deliveryFee: 199,
        totalAdvancePaid: 3349,
        lateDays: 0,
        latePenalty: 0,
        refundAmount: 2500,
        lateInterestRateDisplay: "1.5% / day (₹180/day)",
      },
      status: "PENDING_APPROVAL" as const,
      agreement: {
        agreementId: "AGR-9041",
        documentNumber: "DOC-RZ-2026-9041",
        signedAt: null,
        signature: null,
        termsAgreed: false,
      },
      payment: {
        paymentId: null,
        orderId: null,
        paidAt: null,
        amountPaid: 0,
      },
      simulatedExtraDays: 0,
    },
    {
      id: "RZ-2026-8812",
      itemId: "item-trek-bike",
      itemSnapshot: buildSnapshot("item-trek-bike"),
      renterId: "user-renter-1",
      submittedIdProofs: [
        {
          idType: "Driving License",
          idNumber: "KA-05-2023-889102",
          documentUrl: "https://images.unsplash.com/photo-1544717305-2782549b5136?w=800&auto=format&fit=crop&q=60",
        },
      ],
      fulfillmentChosen: "delivery",
      deliveryAddress: "Flat 402, Green Glen Layout, Bellandur, Bengaluru - 560103",
      deliveryFeeRange: { min: 120, max: 240, defaultEstimate: 160 },
      finalizedDeliveryFee: 150,
      duration: {
        startDate: "2026-11-30",
        endDate: "2026-12-03",
        totalDays: 3,
        rateTier: "daily",
      },
      financials: {
        baseRental: 750,
        safetyDeposit: 3000,
        deliveryFee: 150,
        totalAdvancePaid: 3900,
        lateDays: 0,
        latePenalty: 0,
        refundAmount: 3000,
        lateInterestRateDisplay: "1.5% / day (₹300/day)",
      },
      status: "APPROVED_AWAITING_PAYMENT" as const,
      agreement: {
        agreementId: "AGR-8812",
        documentNumber: "DOC-RZ-2026-8812",
        signedAt: null,
        signature: null,
        termsAgreed: false,
      },
      payment: {
        paymentId: null,
        orderId: null,
        paidAt: null,
        amountPaid: 0,
      },
      simulatedExtraDays: 0,
    },
    {
      id: "RZ-2026-7734",
      itemId: "item-vr-specs",
      itemSnapshot: buildSnapshot("item-vr-specs"),
      renterId: "user-renter-1",
      submittedIdProofs: [
        {
          idType: "Aadhaar Card",
          idNumber: "9102 3341 8722",
          documentUrl: "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800&auto=format&fit=crop&q=60",
        },
        {
          idType: "Employee ID",
          idNumber: "EMP-TECH-4091",
          documentUrl: "https://images.unsplash.com/photo-1523240795612-9a054b0db644?w=800&auto=format&fit=crop&q=60",
        },
      ],
      fulfillmentChosen: "pickup",
      selectedPickupHub: hubs[0],
      deliveryFeeRange: { min: 79, max: 149, defaultEstimate: 99 },
      finalizedDeliveryFee: 0,
      duration: {
        startDate: "2026-11-25",
        endDate: "2026-11-29",
        totalDays: 4,
        rateTier: "daily",
      },
      financials: {
        baseRental: 1596,
        safetyDeposit: 6000,
        deliveryFee: 0,
        totalAdvancePaid: 7596,
        lateDays: 0,
        latePenalty: 0,
        refundAmount: 6000,
        lateInterestRateDisplay: "1.5% / day (₹450/day)",
      },
      status: "ACTIVE" as const,
      agreement: {
        agreementId: "AGR-7734",
        documentNumber: "DOC-RZ-2026-7734",
        signedAt: "2026-11-25T09:30:00Z",
        signature: "Arjun Sharma",
        termsAgreed: true,
      },
      payment: {
        paymentId: "pay_RZ_test_99210",
        orderId: "order_RZ_9018",
        paidAt: "2026-11-25T09:32:00Z",
        amountPaid: 7596,
        method: "UPI (Google Pay)",
      },
      invoice: {
        invoiceNumber: "INV-RZ-2026-7734",
        issuedAt: "2026-11-25T09:32:00Z",
        totalAmount: 7596,
        taxAmount: 287,
        razorpayId: "pay_RZ_test_99210",
      },
      simulatedExtraDays: 0,
    },
  ];

  for (const r of requests) {
    await prisma.rentalRequest.upsert({
      where: { id: r.id },
      update: r,
      create: r,
    });
  }

  console.log("RentZ database seeded successfully!");
}

main()
  .catch((err) => {
    console.error("Seed error:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
