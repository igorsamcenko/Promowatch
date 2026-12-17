async function getInfoCart(id) {
  return await new Promise((resolve) =>
    $.ajax({
      method: 'GET',
      url: '/shop/cart/wcart'
    }).then((res) => {
      let productsInCart = Object.values(res);
      let counter = productsInCart.filter(product => product.code === id);
      resolve(counter.length !== 0);
    })
  )
}

async function addToCart(shopidVal, productidVal, productMeasure) {
  if (productMeasure !== undefined) {
    let measure = productMeasure === 'Так' ? 1 : 0;
    return await fetch('/shop/cart/wquantity', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': document.querySelector('meta[name="csrf-token"]')?.getAttribute('content')
      },
      body: JSON.stringify({
        quantity: 1,
        shopid: shopidVal,
        productid: productidVal,
        searchadd: shopidVal,
        measure: measure
      })
    }).then((response) => {
      if (response.ok) {
        //- window.dataLayer push для динамічного ремаркетингу Google Analytics 4
        window.dataLayer = window.dataLayer || [];
        window.dataLayer.push({
          event: 'add_to_cart',
          ecommerce: {
            items: [{
              item_id: productidVal,
              quantity: 1
            }]
          }
        });
      }
    })
  } else {
    return await fetch('/shop/cart/wquantity', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': document.querySelector('meta[name="csrf-token"]')?.getAttribute('content')
      },
      body: JSON.stringify({
        quantity: 1,
        shopid: shopidVal,
        productid: productidVal,
        searchadd: shopidVal
      })
    }).then((response) => {
      if (response.ok) {
        //- window.dataLayer push для динамічного ремаркетингу Google Analytics 4
        window.dataLayer = window.dataLayer || [];
        window.dataLayer.push({
          event: 'add_to_cart',
          ecommerce: {
            items: [{
              item_id: productidVal,
              quantity: 1
            }]
          }
        });
      }
    })
  }
}