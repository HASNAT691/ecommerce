const express = require('express');
const router = express.Router();
const wishlistLimiter = require("express-rate-limit")({
    windowMs: 60000, max: 60, standardHeaders: true, legacyHeaders: false,
    message: { message: "Too many wishlist updates. Please wait a minute." },
});
const Wishlist = require('../model/wishlist.model');
const Product = require('../model/products.models');
const { isAuthenticated } = require('../middlewares/auth');
const { validId } = require('../services/validation');

// View wishlist - protected route with email verification
router.get('/wishlist', isAuthenticated, async (req, res) => {
    try {
        const userId = req.session.userId;
        const wishlist = await Wishlist.findOne({ userId });
        const user = req.user; // User is now available from middleware

        res.render('pages/Main_Site_pages/wishlist', { 
            wishlist: wishlist || { items: [] },
            layout: 'layout',
            user: user,
            userEmail: user.email // Pass email to view
        });
    } catch (error) {
        console.error('View wishlist error:', error.name);
        res.status(500).send('Error loading wishlist');
    }
});

// Add to wishlist - protected route
router.post('/add-to-wishlist', isAuthenticated, wishlistLimiter, async (req, res) => {
    try {
        if (!validId(req.body.productId)) return res.status(400).json({ message: 'Invalid product.' });
        const product = await Product.findById(req.body.productId);
        if (!product) return res.status(404).json({ message: 'Product unavailable.' });
        const productId = String(product._id);
        const { price, title } = product;
        const picture = product.images[0] || '';
        const userId = req.session.userId;
        const userEmail = req.user.email; // Get email from authenticated user

        // Find existing wishlist or create new one
        let wishlist = await Wishlist.findOne({ userId });
        
        if (!wishlist) {
            // Create new wishlist with required fields
            wishlist = new Wishlist({
                userId,
                userEmail, // Add user email here
                items: []
            });
        }

        // Check if item already exists
        const existingItem = wishlist.items.find(item => String(item.productId) === productId);
        if (!existingItem) {
            // Add new item
            wishlist.items.push({
                productId,
                title,
                price: Number(price),
                picture
            });
            
            try {
                await wishlist.save();
                res.json({
                    success: true,
                    message: 'Item added to wishlist successfully'
                });
            } catch (saveError) {
                console.error('Wishlist save error:', saveError.name);
                res.status(500).json({
                    success: false,
                    message: 'Error saving to wishlist'
                });
            }
        } else {
            res.json({
                success: false,
                message: 'Item is already in your wishlist'
            });
        }
    } catch (error) {
        console.error('Add to wishlist error:', error.name);
        res.status(500).json({
            success: false,
            message: 'Error adding item to wishlist'
        });
    }
});

// Remove from wishlist - protected route
async function removeItem(req, res) {
    try {
        const userId = req.session.userId;
        const productId = req.params.productId || req.body.productId;
        if (!validId(productId)) return res.status(400).json({ message: 'Invalid product.' });

        const wishlist = await Wishlist.findOne({ userId });
        if (!wishlist) {
            return res.status(404).json({
                success: false,
                message: 'Wishlist not found'
            });
        }

        // Find and remove the item
        const initialLength = wishlist.items.length;
        wishlist.items = wishlist.items.filter(item => String(item.productId) !== productId && String(item._id) !== productId);

        // Check if item was found and removed
        if (wishlist.items.length === initialLength) {
            return res.status(404).json({
                success: false,
                message: 'Item not found in wishlist'
            });
        }

        // Save the updated wishlist
        await wishlist.save();

        res.json({
            success: true,
            message: 'Item removed successfully'
        });

    } catch (error) {
        console.error('Remove from wishlist error:', error.name);
        res.status(500).json({
            success: false,
            message: 'Error removing item from wishlist'
        });
    }
}

router.delete('/remove-from-wishlist/:productId', isAuthenticated, wishlistLimiter, removeItem);
router.post(['/remove-from-wishlist', '/remove-from-wishlist/:productId'], isAuthenticated, wishlistLimiter, removeItem);
module.exports = router;
