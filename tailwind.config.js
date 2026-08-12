/** @type {import('tailwindcss').Config} */
module.exports = {
    content: ["./static/**/*.{html,js}"],
    theme: {
        extend: {
            colors: {
                canvas: '#FAFAF8',
                ink: '#1D1D1F',
                pine: '#3D6B4F',
                stone: '#F2F1ED',
                mist: '#86868B',
                fog: '#E5E2DD',
                signal: '#D94E3C',
                amber: '#E8B34B',
                lamplight: '#E8B34B',
                cinnabar: '#D94E3C',
                graphite: '#86868B',
            },
            fontFamily: {
                sans: ['-apple-system', 'BlinkMacSystemFont', '"SF Pro Display"', '"PingFang SC"', '"Microsoft YaHei"', 'sans-serif'],
            },
        }
    }
};
