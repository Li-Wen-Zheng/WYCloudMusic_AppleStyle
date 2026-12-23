//! Pure-Rust NetEase Cloud Music WEAPI (AES-128-CBC + RSA-1024) & EAPI (AES-128-ECB + MD5).

use aes::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyInit, KeyIvInit};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use md5::{Digest, Md5};
use num_bigint::BigUint;
use rand::Rng;
use std::sync::OnceLock;

type Aes128CbcEnc = cbc::Encryptor<aes::Aes128>;
type Aes128EcbEnc = ecb::Encryptor<aes::Aes128>;

const PRESET_KEY: &[u8; 16] = b"0CoJUm6Qyw8W8jud";
const IV: &[u8; 16] = b"0102030405060708";
const EAPI_KEY: &[u8; 16] = b"e82ckenh8dichen8";
const MODULUS_HEX: &str =
    "00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725\
     152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312\
     ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424\
     d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7";
const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

fn aes_cbc_b64(data: &[u8], key: &[u8; 16], iv: &[u8; 16]) -> String {
    let ct = Aes128CbcEnc::new(key.into(), iv.into()).encrypt_padded_vec_mut::<Pkcs7>(data);
    B64.encode(ct)
}

fn aes_ecb_upper_hex(data: &[u8], key: &[u8; 16]) -> String {
    let ct = Aes128EcbEnc::new(key.into()).encrypt_padded_vec_mut::<Pkcs7>(data);
    hex::encode_upper(ct)
}

fn rsa_encrypt_hex(sec_key: &[u8; 16]) -> String {
    static RSA_KEY: OnceLock<(BigUint, BigUint)> = OnceLock::new();
    let (exp, modulus) = RSA_KEY.get_or_init(|| {
        (
            BigUint::from(0x010001u32),
            BigUint::parse_bytes(MODULUS_HEX.as_bytes(), 16).expect("valid RSA modulus"),
        )
    });
    let mut rev = *sec_key;
    rev.reverse();
    let base = BigUint::from_bytes_be(&rev);
    let enc = base.modpow(exp, modulus);
    let h = enc.to_str_radix(16);
    if h.len() < 256 {
        format!("{}{}", "0".repeat(256 - h.len()), h)
    } else {
        h
    }
}

pub fn weapi_encrypt(json_text: &str) -> [(&'static str, String); 2] {
    let mut rng = rand::thread_rng();
    let mut sec_key = [0u8; 16];
    for b in &mut sec_key {
        *b = ALPHABET[rng.gen_range(0..ALPHABET.len())];
    }
    let first = aes_cbc_b64(json_text.as_bytes(), PRESET_KEY, IV);
    let params = aes_cbc_b64(first.as_bytes(), &sec_key, IV);
    let enc_sec_key = rsa_encrypt_hex(&sec_key);
    [("params", params), ("encSecKey", enc_sec_key)]
}

pub fn eapi_encrypt(api_path: &str, json_text: &str) -> String {
    let msg = format!("nobody{}use{}md5forencrypt", api_path, json_text);
    let digest = hex::encode(Md5::digest(msg.as_bytes()));
    let data = format!("{}-36cd4796bfa5b-{}-36cd4796bfa5b-{}", api_path, json_text, digest);
    aes_ecb_upper_hex(data.as_bytes(), EAPI_KEY)
}
