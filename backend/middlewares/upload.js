const multer = require('multer');
const path = require('path');

const allowedTrainingExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const allowedTrainingMimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, 'uploads/'); 
    },
    filename: function (req, file, cb) {
        cb(null, Date.now() + path.extname(file.originalname));
    }
});

const upload = multer({ storage: storage });

const trainingUpload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: function (req, file, cb) {
        const extension = path.extname(file.originalname).toLowerCase();
        if (!allowedTrainingExtensions.has(extension) || !allowedTrainingMimeTypes.has(file.mimetype)) {
            const error = new Error('Format foto harus PNG, JPG, JPEG, atau WEBP.');
            error.code = 'INVALID_FILE_TYPE';
            return cb(error);
        }
        cb(null, true);
    },
});

module.exports = upload;
module.exports.trainingUpload = trainingUpload;
